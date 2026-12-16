//! linger-server: the server process. One Rust binary, one data directory.
//!
//! Library layout exists so integration tests can build the exact production
//! router against a temp SQLite file (AGENTS.md testing rules). `main.rs` is a
//! thin shell around [`config`] + [`db`] + [`app`].

pub mod accounts;
pub mod auth;
pub mod backup;
pub mod config;
pub mod db;
pub mod device_links;
pub mod disk;
pub mod display;
pub mod error;
pub mod expiry;
pub mod export;
pub mod gateway;
pub mod join_line;
pub mod links;
pub mod markdown;
pub mod media;
pub mod names;
pub mod polls;
pub mod push;
pub mod ratelimit;
pub mod repo;
pub mod reset;
pub mod routes;
pub mod setup;
pub mod share_line;
pub mod state;
pub mod status_fields;
pub mod storage;
pub mod turn;
pub mod unsent;
pub mod validate;

pub use state::AppState;

/// Build the full application router. Everything REST lives under `/api/v1`;
/// the gateway is at `/api/v1/gateway` (PROTOCOL preamble).
pub fn app(state: AppState) -> axum::Router {
    routes::router(state)
}

/// The listener the server accepts connections on, given the socket it bound.
///
/// Every accepted connection gets `TCP_NODELAY` (Nagle's algorithm off, #1029).
/// With Nagle on, the kernel holds back a small write while an earlier one
/// waits for its acknowledgement, and the far end delays that acknowledgement
/// for up to 40 ms on Linux. A screen frame's tail, or a lone gateway event,
/// then arrives one delay late: #1028 measured one frame in each run held about
/// 40 ms. On a host that hop is the server to Caddy. The server already writes
/// whole messages (hyper and the WebSocket library buffer them), so Nagle has
/// little to batch.
///
/// The concrete return type is what lets `ConnectInfo<SocketAddr>` still reach
/// the routes: axum implements it for `TapIo` by name, not for any listener.
pub fn listener(
    tcp: tokio::net::TcpListener,
) -> axum::serve::TapIo<tokio::net::TcpListener, fn(&mut tokio::net::TcpStream)> {
    use axum::serve::ListenerExt as _;
    let no_delay: fn(&mut tokio::net::TcpStream) = |stream| {
        if let Err(err) = stream.set_nodelay(true) {
            // The connection still works, only with Nagle's delays.
            tracing::debug!(error = %err, "could not turn off Nagle on a connection");
        }
    };
    tcp.tap_io(no_delay)
}

#[cfg(test)]
mod tests {
    use axum::serve::Listener as _;

    /// Without `TCP_NODELAY` a frame can sit about 40 ms in the kernel (#1029).
    #[tokio::test]
    async fn accepted_connections_have_nagle_off() {
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        let mut listener = super::listener(tcp);
        let _client = tokio::net::TcpStream::connect(addr).await.unwrap();
        let (accepted, _) = listener.accept().await;
        assert!(accepted.nodelay().unwrap(), "Nagle is still on");
    }
}
