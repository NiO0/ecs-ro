//! A message link over TCP. Each message is one frame: a 4-byte little-endian length, then the
//! message's postcard bytes. The socket is non-blocking, so reading and writing never stall the
//! game: incoming bytes collect until a whole frame has arrived, and outgoing bytes wait until
//! the socket takes them.
//!
//! TCP keeps messages reliable and in order, which keeps the session code simple. (A
//! fast-paced game would send position updates over UDP instead, where a late update can
//! simply be dropped.)

use std::io::{self, Read, Write};
use std::net::TcpStream;

use bevy::log::warn;
use serde::{Serialize, de::DeserializeOwned};

/// Frames bigger than this are refused (a broken or hostile peer).
const MAX_FRAME: usize = 1 << 20;
/// A peer that stops reading is dropped once this much is waiting for it.
const MAX_BACKLOG: usize = 8 << 20;

pub struct Link {
    stream: TcpStream,
    incoming: Vec<u8>,
    outgoing: Vec<u8>,
    closed: bool,
}

impl Link {
    pub fn new(stream: TcpStream) -> io::Result<Self> {
        stream.set_nonblocking(true)?;
        // Small messages go out at once instead of waiting to be batched.
        stream.set_nodelay(true)?;
        Ok(Self {
            stream,
            incoming: Vec::new(),
            outgoing: Vec::new(),
            closed: false,
        })
    }

    /// The other side hung up, or the connection broke.
    pub fn is_closed(&self) -> bool {
        self.closed
    }

    /// The other side's address, for logs.
    pub fn peer_address(&self) -> String {
        self.stream.peer_addr().map_or_else(|_| "?".into(), |a| a.to_string())
    }

    /// Queues a message; [`Link::flush`] sends it.
    pub fn send<T: Serialize>(&mut self, message: &T) {
        match postcard::to_allocvec(message) {
            Ok(bytes) => {
                self.outgoing.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
                self.outgoing.extend_from_slice(&bytes);
                if self.outgoing.len() > MAX_BACKLOG {
                    warn!("{} stopped reading: dropping the connection", self.peer_address());
                    self.closed = true;
                }
            }
            Err(e) => warn!("Cannot encode a message: {e}"),
        }
    }

    /// Writes as much of the queue as the socket takes right now.
    pub fn flush(&mut self) {
        while !self.closed && !self.outgoing.is_empty() {
            match self.stream.write(&self.outgoing) {
                Ok(0) => self.closed = true,
                Ok(n) => {
                    self.outgoing.drain(..n);
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => self.closed = true,
            }
        }
    }

    /// Every whole message that has arrived since the last call.
    pub fn receive<T: DeserializeOwned>(&mut self) -> Vec<T> {
        let mut buffer = [0u8; 16 * 1024];
        while !self.closed {
            match self.stream.read(&mut buffer) {
                // The other side hung up (what it sent before that is still read below).
                Ok(0) => self.closed = true,
                Ok(n) => self.incoming.extend_from_slice(&buffer[..n]),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => self.closed = true,
            }
        }

        let mut messages = Vec::new();
        let mut start = 0;
        while let Some(header) = self.incoming.get(start..start + 4) {
            let len = u32::from_le_bytes(header.try_into().expect("4 bytes")) as usize;
            if len > MAX_FRAME {
                warn!(
                    "{} sent a {len}-byte message: dropping the connection",
                    self.peer_address()
                );
                self.closed = true;
                break;
            }
            let Some(frame) = self.incoming.get(start + 4..start + 4 + len) else {
                break; // the rest hasn't arrived yet
            };
            match postcard::from_bytes(frame) {
                Ok(message) => messages.push(message),
                Err(e) => {
                    warn!(
                        "{} sent a message this game can't read ({e}): dropping the connection",
                        self.peer_address()
                    );
                    self.closed = true;
                    break;
                }
            }
            start += 4 + len;
        }
        self.incoming.drain(..start);
        messages
    }
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    use super::*;

    /// A connected pair of links on this machine.
    fn pair() -> (Link, Link) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        (Link::new(server).unwrap(), Link::new(client).unwrap())
    }

    /// Receives until `count` messages have arrived (or a second has passed).
    fn receive_all(link: &mut Link, count: usize) -> Vec<(u32, String)> {
        let start = Instant::now();
        let mut got = Vec::new();
        while got.len() < count && start.elapsed() < Duration::from_secs(1) {
            got.extend(link.receive::<(u32, String)>());
            std::thread::sleep(Duration::from_millis(1));
        }
        got
    }

    #[test]
    fn messages_arrive_whole_and_in_order() {
        let (mut a, mut b) = pair();
        let sent: Vec<(u32, String)> = (0..200).map(|i| (i, "x".repeat(i as usize * 50))).collect();
        for message in &sent {
            a.send(message);
        }
        // Big messages arrive in pieces; each one comes out whole, in order.
        let start = Instant::now();
        let mut got = Vec::new();
        while got.len() < sent.len() && start.elapsed() < Duration::from_secs(2) {
            a.flush();
            got.extend(b.receive::<(u32, String)>());
        }
        assert_eq!(got, sent);
        assert!(!a.is_closed() && !b.is_closed());
    }

    #[test]
    fn hanging_up_is_noticed_after_the_last_message() {
        let (mut a, mut b) = pair();
        a.send(&(7u32, "bye".to_string()));
        a.flush();
        drop(a);
        assert_eq!(receive_all(&mut b, 1), vec![(7, "bye".to_string())]);
        let start = Instant::now();
        while !b.is_closed() && start.elapsed() < Duration::from_secs(1) {
            b.receive::<(u32, String)>();
        }
        assert!(b.is_closed());
    }

    #[test]
    fn garbage_closes_the_link() {
        let (a, mut b) = pair();
        let mut raw = a.stream.try_clone().unwrap();
        raw.set_nonblocking(false).unwrap();
        // A frame claiming to be 100 MB.
        raw.write_all(&(100u32 << 20).to_le_bytes()).unwrap();
        let start = Instant::now();
        while !b.is_closed() && start.elapsed() < Duration::from_secs(1) {
            assert!(b.receive::<(u32, String)>().is_empty());
        }
        assert!(b.is_closed());
    }
}
