//! The computer's sound on Linux (#1034): what the desktop plays through
//! PipeWire, less everything Linger plays, as 20 ms Opus packets.
//!
//! The desktop's screen-sharing portal gives a picture and no sound, so the
//! sound is taken from PipeWire itself. A recording of Linger's own, which
//! links itself to nothing, is linked to every program's sound output but
//! Linger's, and to each new one as it starts: a voice in the call, a chime
//! or a watched share's sound never goes out again, so nobody hears the call
//! come back (Windows leaves out Linger's whole process tree the same way,
//! `windows.rs`).
//!
//! It's all done with PipeWire's own tools, run as child processes:
//! `pw-record` records, `pw-dump` shows what plays and `pw-link` links it.
//! Nothing of PipeWire's is linked into the app, which starts wherever it
//! did before; where the tools aren't there, there is no sound, as before.
//! (GStreamer's PipeWire source can't be used for it: told not to link
//! itself, it doesn't finish starting until something is linked to it.)
//!
//! Whose an output is comes from the process number its program reports
//! (`application.process.id`, on the node or its client) and the one
//! PipeWire saw connect (`pipewire.sec.pid`, the client's). An output is
//! linked only when one of those is a number and none is Linger's or one of
//! its child processes' (WebKit's among them): one that says nothing is
//! left out. An output that plays other outputs' sound on (an effects
//! program, a filter, a loopback) is left out too, so Linger's voice can't
//! come back through one; the programs' own outputs are taken where they
//! start. Nothing else about an output is read: its program's name and what
//! it plays are never looked at, logged or sent (AGENTS.md, hard rule 2).

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::pack::{Packetizer, CHANNELS};
use crate::voice::audio::SAMPLE_RATE;

/// PipeWire's tools this needs: one to record, one to see the graph, one to
/// link in it. They come with PipeWire's sound (Arch's `pipewire` and
/// `pipewire-audio`, Debian's `pipewire-bin`, Fedora's `pipewire-utils`).
const RECORD: &str = "pw-record";
const DUMP: &str = "pw-dump";
const LINK: &str = "pw-link";

/// How often the graph is looked at for an output started since.
const LOOK_EVERY: Duration = Duration::from_secs(1);

/// How long one of the tools has to answer.
const TOOL_WITHIN: Duration = Duration::from_secs(3);

/// How long the recording has to appear in the graph once started.
const START_WITHIN: Duration = Duration::from_secs(5);

/// Looks in a row that fail before the sound counts as ended.
const TRIES: u32 = 3;

/// How far a read may come from where the samples before it put it before
/// it counts as a gap (nothing played, so nothing came): under it, the
/// stamps count samples and follow the clock slowly.
const GAP_MICROS: u64 = 200_000;

/// The class of a program's sound output.
const OUTPUT: &str = "Stream/Output/Audio";

/// The class of a program's recording.
const RECORDING: &str = "Stream/Input/Audio";

/// The two channels the recording takes, each output's linked by its own
/// channel: left to left, right to right, and a mono output to both. An
/// output's other channels (a centre, the bass) are left out.
fn targets(channel: &str) -> &'static [&'static str] {
    match channel {
        "FL" => &["FL"],
        "FR" => &["FR"],
        "MONO" => &["FL", "FR"],
        _ => &[],
    }
}

/// Whether this app can share the computer's sound here: PipeWire's tools,
/// with PipeWire running. Asking opens nothing.
pub fn available() -> bool {
    [RECORD, DUMP, LINK].iter().all(|tool| on_path(tool)) && pipewire_running()
}

/// Whether PipeWire's socket is where its tools will look for it.
fn pipewire_running() -> bool {
    let socket = std::env::var_os("PIPEWIRE_REMOTE").unwrap_or_else(|| "pipewire-0".into());
    std::env::var_os("XDG_RUNTIME_DIR")
        .is_some_and(|dir| std::path::Path::new(&dir).join(socket).exists())
}

/// Whether `tool` is a program on the PATH.
fn on_path(tool: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path)
            .any(|dir| std::fs::metadata(dir.join(tool)).is_ok_and(|meta| meta.is_file()))
    })
}

/// The tools a capture runs: PipeWire's, or a test's stand-ins.
#[derive(Clone, Copy)]
struct Tools {
    record: &'static str,
    dump: &'static str,
    link: &'static str,
}

const PIPEWIRE: Tools = Tools {
    record: RECORD,
    dump: DUMP,
    link: LINK,
};

/// Told once, of the first reason the sound stopped by itself; never once
/// the capture is being dropped.
type Ended = Arc<Mutex<Option<Box<dyn FnOnce(String) + Send>>>>;

fn end(ended: &Ended, stop: &AtomicBool, why: String) {
    if stop.load(Ordering::Relaxed) {
        return;
    }
    if let Some(ended) = lock(ended).take() {
        ended(why);
    }
}

fn lock<T>(held: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The sound being captured. Dropping it stops the recording, and its links
/// go with it.
pub struct Capture {
    recorder: Arc<Mutex<Child>>,
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
}

impl Capture {
    /// Start capturing: each packet, wire-shaped and stamped on the
    /// system's clock, goes to `packet`, and `ended` is told if the sound
    /// stops by itself. What plays as it starts is linked before it
    /// answers.
    ///
    /// # Errors
    ///
    /// Why it couldn't start: PipeWire or its tools.
    pub fn start(
        packet: impl FnMut(Vec<u8>) + Send + 'static,
        ended: impl FnOnce(String) + Send + 'static,
    ) -> Result<Self, String> {
        Self::start_with(PIPEWIRE, packet, ended)
    }

    fn start_with(
        tools: Tools,
        packet: impl FnMut(Vec<u8>) + Send + 'static,
        ended: impl FnOnce(String) + Send + 'static,
    ) -> Result<Self, String> {
        let name = node_name();
        let packetizer = Packetizer::new().map_err(|error| error.to_string())?;
        let stop = Arc::new(AtomicBool::new(false));
        let ended: Ended = Arc::new(Mutex::new(Some(Box::new(ended))));
        let (started, recorder) = mpsc::channel();
        let reader = {
            let (name, stop, ended) = (name.clone(), Arc::clone(&stop), Arc::clone(&ended));
            std::thread::Builder::new()
                .name("linger-screen-sound".into())
                .spawn(move || record(tools, &name, &started, packetizer, packet, &stop, &ended))
                .map_err(|error| error.to_string())?
        };
        let recorder = match recorder.recv_timeout(TOOL_WITHIN) {
            Ok(Ok(recorder)) => recorder,
            Ok(Err(why)) => {
                let _ = reader.join();
                return Err(why);
            }
            Err(_) => return Err(format!("{} didn't start", tools.record)),
        };
        // From here, returning drops it: the recording stops.
        let mut capture = Self {
            recorder,
            stop: Arc::clone(&stop),
            threads: vec![reader],
        };
        // The first look, here: the recording is in the graph, and what
        // plays now is linked, before the share says it has sound.
        let began = Instant::now();
        loop {
            match look(tools, &name) {
                Ok(true) => break,
                Ok(false) if began.elapsed() < START_WITHIN => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Ok(false) => return Err("the recording never appeared".into()),
                Err(why) => return Err(why),
            }
        }
        let linker = std::thread::Builder::new()
            .name("linger-screen-sound-links".into())
            .spawn(move || keep_linking(tools, &name, &stop, &ended))
            .map_err(|error| error.to_string())?;
        capture.threads.push(linker);
        Ok(capture)
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = lock(&self.recorder).kill();
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
        let _ = lock(&self.recorder).wait();
    }
}

/// The recording's node name, this process's own.
fn node_name() -> String {
    format!("linger-screen-sound-{}", std::process::id())
}

/// Run `pw-record`, linked to nothing, and hand what it records to the
/// packetizer and each packet to `packet`, until it stops. It's started on
/// this thread, which lasts as long as it does, and told to stop with the
/// thread, so a Linger that crashes or is killed doesn't leave it
/// recording.
fn record(
    tools: Tools,
    name: &str,
    started: &mpsc::Sender<Result<Arc<Mutex<Child>>, String>>,
    mut packetizer: Packetizer,
    mut packet: impl FnMut(Vec<u8>),
    stop: &AtomicBool,
    ended: &Ended,
) {
    let mut command = Command::new(tools.record);
    command
        .args(["--target", "0", "-P"])
        .arg(format!(
            "{{ node.name = \"{name}\" node.description = \"Linger\" node.dont-reconnect = true }}"
        ))
        .args(["--rate", &SAMPLE_RATE.to_string(), "--channels", "2"])
        .args(["--channel-map", "FL,FR", "--format", "s16", "--raw", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // SAFETY: prctl is async-signal-safe, and changes only the child.
    unsafe {
        command.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let Ok(mut child) = command.spawn() else {
        let _ = started.send(Err(format!("{} isn't here", tools.record)));
        return;
    };
    let Some(mut sound) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        let _ = started.send(Err("no recording".into()));
        return;
    };
    // Too late, the start has given up: it goes.
    if let Err(mpsc::SendError(Ok(recorder))) = started.send(Ok(Arc::new(Mutex::new(child)))) {
        let mut recorder = lock(&recorder);
        let _ = recorder.kill();
        let _ = recorder.wait();
        return;
    }
    let began = Instant::now();
    let mut clock = Clock::default();
    let mut read = vec![0_u8; 16 * 1024];
    let mut held: Vec<u8> = Vec::new();
    let frame_bytes = CHANNELS * 2;
    loop {
        let count = match sound.read(&mut read) {
            Ok(0) | Err(_) => break,
            Ok(count) => count,
        };
        let now = u64::try_from(began.elapsed().as_micros()).unwrap_or(u64::MAX);
        held.extend_from_slice(&read[..count]);
        let whole = held.len() - held.len() % frame_bytes;
        if whole == 0 {
            continue;
        }
        let samples: Vec<i16> = held[..whole]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes(*pair))
            .collect();
        held.drain(..whole);
        let at = clock.stamp(now, samples.len() / CHANNELS);
        for made in packetizer.push(at, &samples) {
            let mut wire = linger_core::screen::ScreenSoundHead {
                micros: made.micros,
            }
            .write()
            .to_vec();
            wire.extend_from_slice(&made.opus);
            packet(wire);
        }
    }
    end(ended, stop, format!("{} stopped", tools.record));
}

/// Stamps for what the recording hands over, in microseconds: where the
/// samples before put each read, following the system's clock slowly, and
/// jumping to it past a gap. A pipe hands sound over late by however long
/// the system took to get to it, which the stamps shouldn't carry.
#[derive(Default)]
struct Clock {
    next: Option<u64>,
}

impl Clock {
    /// When the first of `frames` frames that came in by `now` was
    /// recorded.
    fn stamp(&mut self, now: u64, frames: usize) -> u64 {
        let length = frames as u64 * 1_000_000 / u64::from(SAMPLE_RATE);
        let seen = now.saturating_sub(length);
        let at = match self.next {
            Some(next) if seen.abs_diff(next) <= GAP_MICROS => {
                if seen > next {
                    next + (seen - next) / 16
                } else {
                    next - (next - seen) / 16
                }
            }
            _ => seen,
        };
        self.next = Some(at + length);
        at
    }
}

/// Look at the graph every `LOOK_EVERY` and link what's new, until `stop`;
/// the sound ends when the tools fail `TRIES` times in a row, or the
/// recording leaves the graph.
fn keep_linking(tools: Tools, name: &str, stop: &AtomicBool, ended: &Ended) {
    let mut failed = 0;
    loop {
        let waited = Instant::now();
        while waited.elapsed() < LOOK_EVERY {
            if stop.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let why = match look(tools, name) {
            Ok(true) => {
                failed = 0;
                continue;
            }
            Ok(false) => "the recording left the graph".to_string(),
            Err(why) => why,
        };
        failed += 1;
        if failed >= TRIES {
            end(ended, stop, why);
            return;
        }
    }
}

/// Look at the graph once: link every output to the recording that should
/// be and isn't, and unlink what shouldn't be. False while the recording
/// isn't in the graph.
fn look(tools: Tools, name: &str) -> Result<bool, String> {
    let dump = run(tools.dump, &[])?;
    let graph: Vec<Value> =
        serde_json::from_slice(&dump).map_err(|_| "the graph couldn't be read".to_string())?;
    let Some(plan) = plan(&graph, &linger_processes(), name) else {
        return Ok(false);
    };
    // An output can go between the look and the link: the next look sees
    // it gone.
    for (output, input) in plan.unlink {
        let _ = run(tools.link, &["-d", &output.to_string(), &input.to_string()]);
    }
    for (output, input) in plan.link {
        let _ = run(tools.link, &[&output.to_string(), &input.to_string()]);
    }
    Ok(true)
}

/// Run `tool` with `args`, for what it writes, within `TOOL_WITHIN`.
fn run(tool: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut child = Command::new(tool)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| format!("{tool} isn't here"))?;
    let mut stdout = child.stdout.take().ok_or("no output")?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        out
    });
    let began = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if began.elapsed() < TOOL_WITHIN => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{tool} didn't answer"));
            }
        }
    };
    let out = reader.join().unwrap_or_default();
    if status.success() {
        Ok(out)
    } else {
        Err(format!("{tool} failed"))
    }
}

/// This process and every process under it: what Linger plays from.
fn linger_processes() -> HashSet<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    if let Ok(entries) = std::fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let Some(pid) = entry
                .file_name()
                .to_str()
                .and_then(|name| name.parse().ok())
            else {
                continue;
            };
            if let Some(parent) = std::fs::read_to_string(entry.path().join("stat"))
                .ok()
                .and_then(|stat| parent_of(&stat))
            {
                children.entry(parent).or_default().push(pid);
            }
        }
    }
    let mut ours = HashSet::from([std::process::id()]);
    let mut waiting = vec![std::process::id()];
    while let Some(pid) = waiting.pop() {
        for &child in children.get(&pid).map_or(&[][..], Vec::as_slice) {
            if ours.insert(child) {
                waiting.push(child);
            }
        }
    }
    ours
}

/// A process's parent, from its `/proc/<pid>/stat`: the fourth field, after
/// the name in brackets, which can hold spaces and brackets of its own.
fn parent_of(stat: &str) -> Option<u32> {
    let after = &stat[stat.rfind(')')? + 1..];
    after.split_whitespace().nth(1)?.parse().ok()
}

/// A number in the graph, written as a number or as a string of one.
fn number(value: &Value) -> Option<u32> {
    match value {
        Value::Number(number) => number.as_u64().and_then(|n| u32::try_from(n).ok()),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

/// What a look does, as (output port, recording's input port) pairs.
#[derive(Debug, Default, PartialEq, Eq)]
struct Plan {
    link: Vec<(u32, u32)>,
    unlink: Vec<(u32, u32)>,
}

/// One link in the graph: its ports and their nodes.
struct Link {
    output_port: u32,
    input_port: u32,
    output_node: u32,
    input_node: u32,
}

/// What a look should do, given the graph `pw-dump` wrote: link every
/// program output's left, right and mono channels to the recording named
/// `name`, but outputs from `ours`, those whose process can't be told and
/// those that play other outputs' sound on; and unlink anything else linked
/// to it. `None` while the recording isn't in the graph.
fn plan(graph: &[Value], ours: &HashSet<u32>, name: &str) -> Option<Plan> {
    let of_type = |kind: &'static str| {
        let kind = format!("PipeWire:Interface:{kind}");
        graph
            .iter()
            .filter(move |object| object["type"] == kind.as_str())
    };
    let props = |object: &Value| object["info"]["props"].clone();
    let nodes: HashMap<u32, Value> = of_type("Node")
        .filter_map(|node| Some((number(&node["id"])?, props(node))))
        .collect();
    let clients: HashMap<u32, Value> = of_type("Client")
        .filter_map(|client| Some((number(&client["id"])?, props(client))))
        .collect();
    let recording = nodes
        .iter()
        .find(|(_, props)| props["node.name"] == name)
        .map(|(id, _)| *id)?;
    let mut inputs: HashMap<String, u32> = HashMap::new();
    let mut outputs: Vec<(u32, u32, String)> = Vec::new();
    for port in of_type("Port") {
        let port_props = &port["info"]["props"];
        let (Some(id), Some(node)) = (number(&port["id"]), number(&port_props["node.id"])) else {
            continue;
        };
        let channel = port_props["audio.channel"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let monitor = port_props["port.monitor"] == true || port_props["port.monitor"] == "true";
        match port["info"]["direction"].as_str() {
            Some("input") if node == recording => {
                inputs.insert(channel, id);
            }
            Some("output") if !monitor => outputs.push((node, id, channel)),
            _ => {}
        }
    }
    let links: Vec<Link> = of_type("Link")
        .filter_map(|link| {
            let info = &link["info"];
            Some(Link {
                output_port: number(&info["output-port-id"])?,
                input_port: number(&info["input-port-id"])?,
                output_node: number(&info["output-node-id"])?,
                input_node: number(&info["input-node-id"])?,
            })
        })
        .collect();
    let passed_on = passed_on(&nodes, &links, recording);
    let programs: HashSet<u32> = nodes
        .iter()
        .filter(|(id, props)| {
            props["media.class"] == OUTPUT
                && props["node.link-group"].is_null()
                && !passed_on.contains(id)
        })
        .filter(|(_, props)| {
            let client = number(&props["client.id"]).and_then(|client| clients.get(&client));
            let pids: Vec<u32> = [
                number(&props["application.process.id"]),
                client.and_then(|client| number(&client["application.process.id"])),
                client.and_then(|client| number(&client["pipewire.sec.pid"])),
            ]
            .into_iter()
            .flatten()
            .collect();
            !pids.is_empty() && !pids.iter().any(|pid| ours.contains(pid))
        })
        .map(|(id, _)| *id)
        .collect();
    let wanted: HashSet<(u32, u32)> = outputs
        .iter()
        .filter(|(node, _, _)| programs.contains(node))
        .flat_map(|(_, port, channel)| {
            targets(channel)
                .iter()
                .filter_map(|target| inputs.get(*target).map(|input| (*port, *input)))
                .collect::<Vec<_>>()
        })
        .collect();
    let linked: HashSet<(u32, u32)> = links
        .iter()
        .filter(|link| link.input_node == recording)
        .map(|link| (link.output_port, link.input_port))
        .collect();
    let mut plan = Plan {
        link: wanted.difference(&linked).copied().collect(),
        unlink: linked.difference(&wanted).copied().collect(),
    };
    plan.link.sort_unstable();
    plan.unlink.sort_unstable();
    Some(plan)
}

/// The nodes another output's sound reaches, other than the recording:
/// whatever an output is linked into, and on from there along links; a
/// filter or loopback's own outputs (one `node.link-group`, which passes
/// sound inside itself); and a program's outputs once it records one, as an
/// effects program does. An output among them plays somebody's sound on,
/// Linger's perhaps.
fn passed_on(nodes: &HashMap<u32, Value>, links: &[Link], recording: u32) -> HashSet<u32> {
    let class = |id: &u32| {
        nodes
            .get(id)
            .and_then(|props| props["media.class"].as_str())
            .unwrap_or_default()
    };
    let mut reached: HashSet<u32> = HashSet::new();
    let mut waiting: VecDeque<u32> = links
        .iter()
        .filter(|link| class(&link.output_node).starts_with(OUTPUT))
        .map(|link| link.input_node)
        .collect();
    while let Some(id) = waiting.pop_front() {
        if id == recording || !reached.insert(id) {
            continue;
        }
        waiting.extend(
            links
                .iter()
                .filter(|link| link.output_node == id)
                .map(|link| link.input_node),
        );
        let Some(props) = nodes.get(&id) else {
            continue;
        };
        let group = props["node.link-group"].as_str();
        let client = class(&id)
            .starts_with(RECORDING)
            .then(|| number(&props["client.id"]))
            .flatten();
        waiting.extend(
            nodes
                .iter()
                .filter(|(other, other_props)| {
                    class(other).starts_with(OUTPUT)
                        && (group.is_some_and(|group| other_props["node.link-group"] == group)
                            || client.is_some_and(|client| {
                                number(&other_props["client.id"]) == Some(client)
                            }))
                })
                .map(|(other, _)| *other),
        );
    }
    reached
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NAME: &str = "linger-screen-sound-1";

    fn node(id: u32, class: &str, client: u32, extra: Value) -> Value {
        let mut props =
            json!({ "media.class": class, "node.name": format!("n{id}"), "client.id": client });
        if let (Some(props), Some(extra)) = (props.as_object_mut(), extra.as_object()) {
            props.extend(extra.clone());
        }
        json!({ "id": id, "type": "PipeWire:Interface:Node", "info": { "props": props } })
    }

    fn client(id: u32, app_pid: Option<u32>, sec_pid: Option<u32>) -> Value {
        let mut props = json!({});
        if let Some(pid) = app_pid {
            props["application.process.id"] = json!(pid.to_string());
        }
        if let Some(pid) = sec_pid {
            props["pipewire.sec.pid"] = json!(pid);
        }
        json!({ "id": id, "type": "PipeWire:Interface:Client", "info": { "props": props } })
    }

    fn port(id: u32, node: u32, direction: &str, channel: &str) -> Value {
        json!({ "id": id, "type": "PipeWire:Interface:Port",
                "info": { "direction": direction, "props": { "node.id": node, "audio.channel": channel } } })
    }

    fn monitor(id: u32, node: u32, channel: &str) -> Value {
        json!({ "id": id, "type": "PipeWire:Interface:Port",
                "info": { "direction": "output",
                          "props": { "node.id": node, "audio.channel": channel, "port.monitor": true } } })
    }

    fn link(output_port: u32, output_node: u32, input_port: u32, input_node: u32) -> Value {
        json!({ "id": 9000 + output_port, "type": "PipeWire:Interface:Link",
                "info": { "output-port-id": output_port, "output-node-id": output_node,
                          "input-port-id": input_port, "input-node-id": input_node } })
    }

    /// The recording (node 10, inputs 11 and 12) and Linger, process 100
    /// with its web view 101 under it; then `more`.
    fn graph(more: Vec<Value>) -> Vec<Value> {
        let mut graph = vec![
            client(1, Some(100), Some(100)),
            node(10, RECORDING, 1, json!({ "node.name": NAME })),
            port(11, 10, "input", "FL"),
            port(12, 10, "input", "FR"),
            monitor(13, 10, "FL"),
            // The speakers.
            client(2, Some(50), Some(50)),
            node(20, "Audio/Sink", 2, json!({ "device.id": 7 })),
            port(21, 20, "input", "FL"),
            port(22, 20, "input", "FR"),
            monitor(23, 20, "FL"),
            monitor(24, 20, "FR"),
        ];
        graph.extend(more);
        graph
    }

    fn ours() -> HashSet<u32> {
        HashSet::from([100, 101])
    }

    fn links(graph: &[Value]) -> Vec<(u32, u32)> {
        plan(graph, &ours(), NAME).expect("the recording").link
    }

    #[test]
    fn a_programs_output_is_linked_by_its_channels_and_a_mono_one_to_both() {
        let graph = graph(vec![
            // A PipeWire program: its process on its client, as PipeWire saw it connect.
            client(3, Some(300), Some(300)),
            node(30, OUTPUT, 3, json!({})),
            port(31, 30, "output", "FL"),
            port(32, 30, "output", "FR"),
            link(31, 30, 21, 20),
            link(32, 30, 22, 20),
            // A Pulse program: its process on its node, the client PipeWire's Pulse server's.
            client(4, Some(400), Some(5)),
            node(40, OUTPUT, 4, json!({ "application.process.id": 400 })),
            port(41, 40, "output", "MONO"),
            // Surround: only left and right.
            client(6, None, Some(600)),
            node(60, OUTPUT, 6, json!({})),
            port(61, 60, "output", "FL"),
            port(62, 60, "output", "FR"),
            port(63, 60, "output", "FC"),
            port(64, 60, "output", "LFE"),
        ]);
        assert_eq!(
            links(&graph),
            vec![(31, 11), (32, 12), (41, 11), (41, 12), (61, 11), (62, 12)]
        );
    }

    #[test]
    fn lingers_own_outputs_and_any_whose_process_cant_be_told_are_left_out() {
        let graph = graph(vec![
            // Linger's voice, a Pulse client: its process on its node.
            client(3, Some(100), Some(5)),
            node(30, OUTPUT, 3, json!({ "application.process.id": 100 })),
            port(31, 30, "output", "FL"),
            // Linger's web view, a process under it.
            client(4, Some(101), Some(101)),
            node(40, OUTPUT, 4, json!({})),
            port(41, 40, "output", "FL"),
            // One that says it's somebody else's, through a client PipeWire saw was Linger.
            client(5, Some(999), Some(100)),
            node(50, OUTPUT, 5, json!({})),
            port(51, 50, "output", "FL"),
            // One that says no process at all.
            client(6, None, None),
            node(60, OUTPUT, 6, json!({})),
            port(61, 60, "output", "FL"),
        ]);
        assert_eq!(links(&graph), vec![]);
    }

    #[test]
    fn only_programs_outputs_and_only_links_not_there_yet() {
        let graph = graph(vec![
            // A microphone and the speakers' own monitor: not programs' sound.
            node(25, "Audio/Source", 2, json!({ "device.id": 8 })),
            port(26, 25, "output", "FL"),
            // A program playing on the speakers, linked to the recording on its left.
            client(3, Some(300), Some(300)),
            node(30, OUTPUT, 3, json!({})),
            port(31, 30, "output", "FL"),
            port(32, 30, "output", "FR"),
            link(31, 30, 21, 20),
            link(32, 30, 22, 20),
            link(31, 30, 11, 10),
        ]);
        let plan = plan(&graph, &ours(), NAME).expect("the recording");
        assert_eq!(plan.link, vec![(32, 12)]);
        assert_eq!(plan.unlink, vec![]);
    }

    #[test]
    fn nothing_is_linked_until_the_recording_is_in_the_graph() {
        let graph = vec![
            client(3, Some(300), Some(300)),
            node(30, OUTPUT, 3, json!({})),
            port(31, 30, "output", "FL"),
        ];
        assert_eq!(plan(&graph, &ours(), NAME), None);
    }

    #[test]
    fn an_output_that_plays_other_outputs_sound_on_is_left_out_and_theirs_is_taken_where_it_starts()
    {
        let graph = graph(vec![
            // Linger's voice.
            client(3, Some(100), Some(5)),
            node(30, OUTPUT, 3, json!({ "application.process.id": 100 })),
            port(31, 30, "output", "FL"),
            // An equalizer PipeWire runs: a sink, and its output in the same link group.
            client(4, Some(5), Some(5)),
            node(
                40,
                "Audio/Sink",
                4,
                json!({ "node.link-group": "filter-chain-1" }),
            ),
            port(41, 40, "input", "FL"),
            node(
                42,
                OUTPUT,
                4,
                json!({ "node.link-group": "filter-chain-1" }),
            ),
            port(43, 42, "output", "FL"),
            link(31, 30, 41, 40),
            link(43, 42, 21, 20),
            // An effects program: its own sink, which it records and plays on.
            client(5, Some(500), Some(500)),
            node(50, "Audio/Sink", 5, json!({})),
            port(51, 50, "input", "FL"),
            monitor(52, 50, "FL"),
            node(53, RECORDING, 5, json!({})),
            port(54, 53, "input", "FL"),
            node(55, OUTPUT, 5, json!({})),
            port(56, 55, "output", "FL"),
            link(31, 30, 51, 50),
            link(52, 50, 54, 53),
            link(56, 55, 21, 20),
            // A chain of filters linked in the graph, ending in another program's output.
            client(6, Some(600), Some(600)),
            node(60, "Audio/Sink", 6, json!({})),
            monitor(61, 60, "FL"),
            node(62, "Audio/Filter", 6, json!({})),
            port(63, 62, "input", "FL"),
            port(64, 62, "output", "FL"),
            node(65, OUTPUT, 6, json!({})),
            port(66, 65, "input", "FL"),
            port(67, 65, "output", "FL"),
            link(31, 30, 60, 60),
            link(61, 60, 63, 62),
            link(64, 62, 66, 65),
            // A game playing into the equalizer: its own output is taken.
            client(7, Some(700), Some(700)),
            node(70, OUTPUT, 7, json!({})),
            port(71, 70, "output", "FL"),
            link(71, 70, 41, 40),
        ]);
        assert_eq!(links(&graph), vec![(71, 11)]);
    }

    #[test]
    fn what_shouldnt_be_linked_to_the_recording_is_unlinked() {
        let graph = graph(vec![
            // Linger's voice, a microphone and a game, all linked to the recording.
            client(3, Some(100), Some(5)),
            node(30, OUTPUT, 3, json!({ "application.process.id": 100 })),
            port(31, 30, "output", "FL"),
            link(31, 30, 11, 10),
            node(25, "Audio/Source", 2, json!({ "device.id": 8 })),
            port(26, 25, "output", "FR"),
            link(26, 25, 12, 10),
            client(4, Some(400), Some(400)),
            node(40, OUTPUT, 4, json!({})),
            port(41, 40, "output", "FL"),
            port(42, 40, "output", "FR"),
            link(41, 40, 11, 10),
        ]);
        assert_eq!(
            plan(&graph, &ours(), NAME),
            Some(Plan {
                link: vec![(42, 12)],
                unlink: vec![(26, 12), (31, 11)],
            })
        );
    }

    #[test]
    fn a_processs_parent_is_read_past_a_name_with_brackets_and_spaces() {
        assert_eq!(
            parent_of("1234 (Web Content (x)) S 99 1234 1234 0"),
            Some(99)
        );
        assert_eq!(parent_of("5 (sh) R 1 5 5"), Some(1));
        assert_eq!(parent_of("garbage"), None);
        // This process is its own, and its parent isn't.
        let ours = linger_processes();
        assert!(ours.contains(&std::process::id()));
        let parent = std::fs::read_to_string("/proc/self/stat")
            .ok()
            .and_then(|stat| parent_of(&stat));
        assert!(parent.is_some_and(|parent| !ours.contains(&parent)));
    }

    #[test]
    fn the_stamps_count_samples_through_a_late_read_and_jump_over_a_gap() {
        let mut clock = Clock::default();
        // 20 ms reads: one on time, one 5 ms late, one on time again.
        assert_eq!(clock.stamp(20_000, 960), 0);
        let late = clock.stamp(45_000, 960);
        assert!((20_000..21_000).contains(&late), "{late}");
        let next = clock.stamp(60_000, 960);
        assert!(next.abs_diff(late + 20_000) < 1_000, "{next}");
        // Nothing played for most of a second: the stamps go where the clock is.
        assert_eq!(clock.stamp(1_000_000, 960), 980_000);
    }

    #[test]
    fn without_pipewires_tools_the_sound_doesnt_start() {
        let tools = Tools {
            record: "linger-no-such-tool",
            dump: "linger-no-such-tool",
            link: "linger-no-such-tool",
        };
        let began = Instant::now();
        let started = Capture::start_with(tools, |_| {}, |_| {});
        assert!(started.is_err());
        assert!(began.elapsed() < Duration::from_secs(1));
    }

    use gstreamer as gst;
    use gstreamer::prelude::*;

    /// A sink that plays to nothing, driving itself, for a test's sound to
    /// go to instead of the speakers; gone with its `pw-cli`.
    struct SilentSink {
        name: String,
        cli: Child,
    }

    impl SilentSink {
        fn new() -> Option<Self> {
            use std::io::Write;
            let name = format!("linger-test-silent-{}", std::process::id());
            let mut cli = Command::new("pw-cli")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            writeln!(
                cli.stdin.as_mut()?,
                "create-node adapter {{ factory.name=support.null-audio-sink node.name={name} \
                 media.class=Audio/Sink audio.position=[FL FR] priority.driver=1 node.driver=true \
                 node.always-process=true object.linger=false }}"
            )
            .ok()?;
            let sink = Self { name, cli };
            let began = Instant::now();
            while began.elapsed() < Duration::from_secs(3) {
                if sink.there() {
                    return Some(sink);
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            None
        }

        /// Whether it's in the graph: a sound sent to it then can't reach the speakers.
        fn there(&self) -> bool {
            dumped()
                .iter()
                .any(|object| object["info"]["props"]["node.name"] == self.name.as_str())
        }

        /// Play `file` to it, from `play`'s process, once it's sure to be there.
        fn play(&self, play: &mut Command, file: &std::path::Path) -> Child {
            assert!(self.there(), "the silent sink went");
            play.args(["pw-play", "--volume", "0.3", "--target", &self.name])
                .arg(file)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("pw-play")
        }
    }

    impl Drop for SilentSink {
        fn drop(&mut self) {
            let _ = self.cli.kill();
            let _ = self.cli.wait();
        }
    }

    fn dumped() -> Vec<Value> {
        run(DUMP, &[])
            .ok()
            .and_then(|dump| serde_json::from_slice(&dump).ok())
            .unwrap_or_default()
    }

    /// A five-second tone, as a WAV file in `dir`.
    fn tone(dir: &std::path::Path) -> std::path::PathBuf {
        let file = dir.join("tone.wav");
        let pipeline = gst::parse_launch(&format!(
            "audiotestsrc num-buffers=250 freq=440 ! audio/x-raw,rate=48000,channels=2 ! wavenc ! filesink location={}",
            file.display()
        ))
        .expect("the tone");
        pipeline.set_state(gst::State::Playing).expect("it plays");
        let bus = pipeline.bus().expect("a bus");
        let _ = bus.timed_pop_filtered(
            gst::ClockTime::from_seconds(10),
            &[gst::MessageType::Eos, gst::MessageType::Error],
        );
        let _ = pipeline.set_state(gst::State::Null);
        file
    }

    /// The output ports of process `pid`'s outputs, and the recording's
    /// input ports, by channel; and the links between them.
    fn between(pid: u32) -> (Vec<(u32, String)>, HashMap<String, u32>, usize) {
        let graph = dumped();
        let id = |object: &Value| number(&object["id"]);
        let recording = graph
            .iter()
            .find(|object| object["info"]["props"]["node.name"] == node_name().as_str())
            .and_then(id);
        let clients: HashSet<u32> = graph
            .iter()
            .filter(|object| {
                object["type"] == "PipeWire:Interface:Client"
                    && number(&object["info"]["props"]["application.process.id"]) == Some(pid)
            })
            .filter_map(id)
            .collect();
        let theirs: HashSet<u32> = graph
            .iter()
            .filter(|object| {
                object["type"] == "PipeWire:Interface:Node"
                    && number(&object["info"]["props"]["client.id"])
                        .is_some_and(|client| clients.contains(&client))
            })
            .filter_map(id)
            .collect();
        let mut outputs = Vec::new();
        let mut inputs = HashMap::new();
        for port in graph
            .iter()
            .filter(|object| object["type"] == "PipeWire:Interface:Port")
        {
            let props = &port["info"]["props"];
            let (Some(port_id), Some(node)) = (id(port), number(&props["node.id"])) else {
                continue;
            };
            let channel = props["audio.channel"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            match port["info"]["direction"].as_str() {
                Some("output") if theirs.contains(&node) && props["port.monitor"] != true => {
                    outputs.push((port_id, channel));
                }
                Some("input") if Some(node) == recording => {
                    inputs.insert(channel, port_id);
                }
                _ => {}
            }
        }
        let linked = graph
            .iter()
            .filter(|object| object["type"] == "PipeWire:Interface:Link")
            .filter(|link| {
                Some(number(&link["info"]["input-node-id"])).flatten() == recording
                    && number(&link["info"]["output-node-id"])
                        .is_some_and(|node| theirs.contains(&node))
            })
            .count();
        (outputs, inputs, linked)
    }

    fn wait_for(within: Duration, done: impl Fn() -> bool) -> bool {
        let began = Instant::now();
        while !done() {
            if began.elapsed() > within {
                return false;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        true
    }

    #[test]
    #[ignore = "needs a running PipeWire, and puts a silent sink and a test tone in it for a few seconds"]
    fn only_other_programs_sound_reaches_the_share() {
        if !available() || !on_path("pw-cli") || !on_path("pw-play") || !on_path("setsid") {
            eprintln!("skipped: no PipeWire and its tools here");
            return;
        }
        gst::init().expect("GStreamer");
        let Some(sink) = SilentSink::new() else {
            eprintln!("skipped: no silent sink could be made");
            return;
        };
        let dir = std::env::temp_dir().join(format!("linger-sound-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a folder");
        let tone = tone(&dir);
        // Linger's own sound: this process's, through PipeWire's Pulse
        // server as Linger's voice goes, and a process's under it.
        let own = gst::parse_launch(&format!(
            "audiotestsrc is-live=true freq=660 volume=0.3 ! audio/x-raw,rate=48000,channels=2 ! pulsesink device={}",
            sink.name
        ))
        .ok();
        if let Some(own) = &own {
            assert!(sink.there());
            let _ = own.set_state(gst::State::Playing);
        }
        let mut child = sink.play(&mut Command::new("env"), &tone);
        std::thread::sleep(Duration::from_millis(500));
        let packets = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = Arc::clone(&packets);
        let endings: Arc<Mutex<Vec<String>>> = Arc::default();
        let ended = Arc::clone(&endings);
        let capture = Capture::start(
            move |_| {
                counted.fetch_add(1, Ordering::Relaxed);
            },
            move |why| lock(&ended).push(why),
        )
        .expect("the capture starts");
        std::thread::sleep(Duration::from_millis(2_500));
        let before = packets.load(Ordering::Relaxed);
        // Linked by hand, Linger's own is unlinked at the next look.
        let (outputs, inputs, _) = between(child.id());
        let forced = outputs
            .iter()
            .filter_map(|(port, channel)| inputs.get(channel).map(|input| (*port, *input)))
            .filter(|(port, input)| run(LINK, &[&port.to_string(), &input.to_string()]).is_ok())
            .count();
        let unlinked = wait_for(Duration::from_secs(3), || between(child.id()).2 == 0);
        let after_unlinking = packets.load(Ordering::Relaxed);
        // Another program's, started after the capture: linked within a look.
        let mut game = sink.play(Command::new("setsid").arg("-f"), &tone);
        let began = Instant::now();
        let arrived = wait_for(Duration::from_secs(4), || {
            packets.load(Ordering::Relaxed) > after_unlinking
        });
        eprintln!(
            "before {before}, forced {forced}, unlinked {unlinked}, other program's sound after {:?}",
            began.elapsed()
        );
        drop(capture);
        if let Some(own) = own {
            let _ = own.set_state(gst::State::Null);
        }
        let _ = child.kill();
        let _ = child.wait();
        let _ = game.wait();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(before, 0, "Linger's own sound reached the share");
        assert!(forced > 0, "nothing to link by hand");
        assert!(unlinked, "Linger's own output linked by hand stayed linked");
        assert!(arrived, "another program's sound didn't reach the share");
        assert!(lock(&endings).is_empty(), "{:?}", lock(&endings));
    }
}
