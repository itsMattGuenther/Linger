-- Boards (SPEC §4.21, PROTOCOL §3.2 and §4, #987, #989).
--
-- A board is a room whose messages are posts and replies, so it is a row in
-- `rooms` with `kind = 'board'`, as a DM is one with `kind = 'dm'`: same
-- messages, same files, same reactions, and every surface that handles a
-- message handles a post. Two columns on `messages` are the whole difference.
--
-- `title` is set on the message that opens a post, and only there; it is
-- emptied to '' (never NULL) when the opening is deleted, so the tombstone
-- still says it opened a post. `post_id` is set on a reply, and names the
-- message that opens its post. Exactly one of them on a board, neither
-- anywhere else, which the routes enforce.
ALTER TABLE messages ADD COLUMN title TEXT;
ALTER TABLE messages ADD COLUMN post_id BLOB REFERENCES messages(id);

-- A post's replies, oldest first, deleted ones included, for reading it.
CREATE INDEX idx_messages_post ON messages(post_id, id) WHERE post_id IS NOT NULL;
-- Its replies still there, for the triggers below: the newest of them is
-- found at the end of this one without walking past the deleted replies
-- that collect at the end of the one above.
CREATE INDEX idx_messages_post_live ON messages(post_id, id)
  WHERE post_id IS NOT NULL AND deleted_at IS NULL;

-- One row per post, for the board's list: pinned posts first, then the
-- rest, each part newest activity first by `newest_id`, its newest message
-- still there (a reply, or its own id while it has none). Everything else
-- about a post is its opening's; `pinned` is a copy of whether the opening
-- is pinned, so each part of the list walks the index in order and stops
-- at a page's end rather than sorting the whole board.
--
-- `newest_id` and `pinned` are kept by the triggers below and by nothing
-- else, as the search index is: every way a reply is posted or deleted (a
-- person, the host, a whole post at once, an account deleted with
-- everything it wrote) moves it, and none of them can forget to.
CREATE TABLE posts (
  id              BLOB PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  room_id         BLOB NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  newest_id       BLOB NOT NULL,
  pinned          INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX idx_posts_order ON posts(room_id, pinned, newest_id);

CREATE TRIGGER posts_opened AFTER INSERT ON messages
WHEN new.title IS NOT NULL BEGIN
  INSERT INTO posts (id, room_id, newest_id, pinned)
  VALUES (new.id, new.room_id, new.id, new.pinned_at IS NOT NULL);
END;

-- Pinned or unpinned, and unpinned when deleted: the tombstone empties
-- `pinned_at` and keeps a title ('').
CREATE TRIGGER posts_pinned AFTER UPDATE OF pinned_at ON messages
WHEN new.title IS NOT NULL BEGIN
  UPDATE posts SET pinned = (new.pinned_at IS NOT NULL) WHERE id = new.id;
END;

-- Worked out again rather than moved to the new reply, so a reply whose id
-- was minted a moment before another's but written after can't put a post
-- behind where it belongs.
CREATE TRIGGER posts_replied AFTER INSERT ON messages
WHEN new.post_id IS NOT NULL BEGIN
  UPDATE posts SET newest_id = COALESCE(
    (SELECT MAX(r.id) FROM messages r WHERE r.post_id = posts.id AND r.deleted_at IS NULL),
    posts.id)
  WHERE id = new.post_id;
END;

-- A deleted reply stops counting, so its post goes back to where the reply
-- before put it.
CREATE TRIGGER posts_reply_deleted AFTER UPDATE OF deleted_at ON messages
WHEN new.post_id IS NOT NULL BEGIN
  UPDATE posts SET newest_id = COALESCE(
    (SELECT MAX(r.id) FROM messages r WHERE r.post_id = posts.id AND r.deleted_at IS NULL),
    posts.id)
  WHERE id = new.post_id;
END;

-- Each person's place in each post they've opened (SPEC §4.21, PROTOCOL §4):
-- the newest message in it they've read, moved forward only. A post nobody
-- has opened has no row, and its place is worked out from when the person
-- joined. Never a count: a place is a message id (AGENTS rule 3). Deleting a
-- whole post takes every row for it.
CREATE TABLE post_reads (
  user_id         BLOB NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id         BLOB NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  last_read_id    BLOB NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
) WITHOUT ROWID;
CREATE INDEX idx_post_reads_post ON post_reads(post_id);

-- A phone hears about boards only when its app said it knows them (PROTOCOL
-- §5): an app from before boards never says so, and couldn't open one.
ALTER TABLE push_devices ADD COLUMN boards INTEGER NOT NULL DEFAULT 0;

-- Search finds a post's title with its opening's words, as if it were their
-- first line (PROTOCOL §6), so a snippet can show it. The four triggers from
-- 0004 that write a message's words are made again with the title in front;
-- a message that opens no post has none, and indexes as before. Nothing to
-- backfill: no message has a title yet. The update trigger fires on `title`
-- too, so an edited title is found by its new words and not its old ones.
DROP TRIGGER message_fts_ai;
DROP TRIGGER message_fts_au;
DROP TRIGGER message_fts_attach_au;
DROP TRIGGER message_fts_attach_ad;

CREATE TRIGGER message_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO message_fts (rowid, body, filenames)
  SELECT new.rowid, COALESCE(new.title || char(10), '') || new.body, ''
  WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER message_fts_au AFTER UPDATE OF body, deleted_at, title ON messages BEGIN
  DELETE FROM message_fts WHERE rowid = old.rowid;
  INSERT INTO message_fts (rowid, body, filenames)
  SELECT new.rowid,
         COALESCE(new.title || char(10), '') || new.body,
         COALESCE((SELECT group_concat(a.filename, char(31))
                   FROM attachments a
                   WHERE a.message_id = new.id AND a.state = 'complete'), '')
  WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER message_fts_attach_au
AFTER UPDATE OF message_id, filename, state ON attachments BEGIN
  DELETE FROM message_fts
  WHERE rowid = (SELECT m.rowid FROM messages m WHERE m.id = old.message_id);
  INSERT INTO message_fts (rowid, body, filenames)
  SELECT m.rowid,
         COALESCE(m.title || char(10), '') || m.body,
         COALESCE((SELECT group_concat(a.filename, char(31))
                   FROM attachments a
                   WHERE a.message_id = m.id AND a.state = 'complete'), '')
  FROM messages m
  WHERE m.id = old.message_id AND m.deleted_at IS NULL;

  DELETE FROM message_fts
  WHERE rowid = (SELECT m.rowid FROM messages m WHERE m.id = new.message_id);
  INSERT INTO message_fts (rowid, body, filenames)
  SELECT m.rowid,
         COALESCE(m.title || char(10), '') || m.body,
         COALESCE((SELECT group_concat(a.filename, char(31))
                   FROM attachments a
                   WHERE a.message_id = m.id AND a.state = 'complete'), '')
  FROM messages m
  WHERE m.id = new.message_id AND m.deleted_at IS NULL;
END;

CREATE TRIGGER message_fts_attach_ad AFTER DELETE ON attachments BEGIN
  DELETE FROM message_fts
  WHERE rowid = (SELECT m.rowid FROM messages m WHERE m.id = old.message_id);
  INSERT INTO message_fts (rowid, body, filenames)
  SELECT m.rowid,
         COALESCE(m.title || char(10), '') || m.body,
         COALESCE((SELECT group_concat(a.filename, char(31))
                   FROM attachments a
                   WHERE a.message_id = m.id AND a.state = 'complete'), '')
  FROM messages m
  WHERE m.id = old.message_id AND m.deleted_at IS NULL;
END;
