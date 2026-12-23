// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import {
  LOCAL_FRONTEND_CORS_REASON,
  LOCAL_FRONTEND_ORIGIN_PATTERN,
} from "../utils/generated-cors.js";
import type { BackendLanguageProvider } from "./types.js";

/**
 * Rattle (https://github.com/anthropics/rattle) is compiled into the image, like Rust, and has no reload process.
 * `rattle-build` is the wrapper in the toolchain that `.github/workflows/rattle-toolchain.yml` bootstraps and publishes:
 * it builds `src/main.rt` against the bundled standard library without proofs. Tilt rebuilds the image when a watched
 * file changes (the engine returns no live-update rules).
 */
export const RATTLE_DEV_COMMAND = "rattle-build src/main.rt app";

export const rattleBackendProvider: BackendLanguageProvider = {
  id: "rattle",
  label: "Rattle (std::net)",
  devCommand: RATTLE_DEV_COMMAND,
  watch: ["src/**/*.rt"],
  gitignore: ["app", "build/"],
  installHint: "docker is enough: the image downloads the Rattle toolchain (x86-64 Linux) for you",
  createFiles(name) {
    return [
      {
        filename: "src/main.rt",
        content: `// A small HTTP backend in Rattle, the verified Rust-like language from https://github.com/anthropics/rattle.
// It uses only the standard library (std::net), so it builds with \`rattle-build src/main.rt app\` and no package manager.
// Flisk builds it without proofs (\`rattle build --unproved\`); add requires/ensures contracts and build it with Bazel
// to prove it (see the Rattle guide).
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};

// ${LOCAL_FRONTEND_CORS_REASON}
// This is the rule ${LOCAL_FRONTEND_ORIGIN_PATTERN}
// checked byte by byte, since the standard library has no regular expressions.
fn is_local_frontend(origin: &[u8]) -> bool {
    let rest: &[u8] = if origin.starts_with(b"http://") {
        &origin[7..]
    } else if origin.starts_with(b"https://") {
        &origin[8..]
    } else {
        return false;
    };
    // An optional :port, all digits.
    let mut host_end = rest.len();
    let mut i = 0;
    while i < rest.len() {
        if rest[i] == b':' {
            host_end = i;
            if i + 1 == rest.len() {
                return false;
            }
            let mut j = i + 1;
            while j < rest.len() {
                if !rest[j].is_ascii_digit() {
                    return false;
                }
                j += 1;
            }
            break;
        }
        i += 1;
    }
    let host = &rest[..host_end];
    let suffix: &[u8] = b".localhost";
    if host.len() <= suffix.len() || !host.ends_with(suffix) {
        return false;
    }
    // One or more labels of [a-z0-9-], each followed by a dot.
    let labels = &host[..host.len() - suffix.len()];
    let mut label_length = 0;
    let mut k = 0;
    while k < labels.len() {
        let byte = labels[k];
        if byte == b'.' {
            if label_length == 0 {
                return false;
            }
            label_length = 0;
        } else if byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' {
            label_length += 1;
        } else {
            return false;
        }
        k += 1;
    }
    label_length > 0
}

fn parse_port(value: &[u8]) -> u16 {
    if value.is_empty() || value.len() > 5 {
        return 3000;
    }
    let mut port: u32 = 0;
    let mut i = 0;
    while i < value.len() {
        if !value[i].is_ascii_digit() {
            return 3000;
        }
        port = port * 10 + (value[i] - b'0') as u32;
        i += 1;
    }
    if port == 0 || port > 65535 {
        return 3000;
    }
    port as u16
}

// The value of a header, matched without regard to case, or an empty slice.
fn header<'a>(request: &'a [u8], name: &[u8]) -> &'a [u8] {
    let mut start = 0;
    let mut i = 0;
    while i + 1 < request.len() {
        if request[i] == b'\\r' && request[i + 1] == b'\\n' {
            let line = &request[start..i];
            if line.is_empty() {
                break;
            }
            if line.len() > name.len() + 1 && line[name.len()] == b':' && line[..name.len()].eq_ignore_ascii_case(name) {
                let mut value = &line[name.len() + 1..];
                while !value.is_empty() && value[0] == b' ' {
                    value = &value[1..];
                }
                return value;
            }
            start = i + 2;
            i += 1;
        }
        i += 1;
    }
    &request[..0]
}

// The method and the path without its query, from the request line.
fn request_line(request: &[u8]) -> (&[u8], &[u8]) {
    let mut first_space = request.len();
    let mut i = 0;
    while i < request.len() {
        if request[i] == b' ' {
            first_space = i;
            break;
        }
        i += 1;
    }
    let method = &request[..first_space];
    let mut path_end = first_space + 1;
    while path_end < request.len() && request[path_end] != b' ' && request[path_end] != b'?' && request[path_end] != b'\\r' {
        path_end += 1;
    }
    let path = if first_space + 1 <= path_end && path_end <= request.len() { &request[first_space + 1..path_end] } else { &request[..0] };
    (method, path)
}

fn respond(request: &[u8]) -> String {
    let (method, path) = request_line(request);
    let origin = header(request, b"origin");
    let mut cors = String::new();
    if is_local_frontend(origin) {
        cors.push_str("Access-Control-Allow-Origin: ");
        cors.push_str(std::str::from_utf8(origin).unwrap_or(""));
        cors.push_str("\\r\\nVary: Origin\\r\\nAccess-Control-Allow-Methods: *\\r\\nAccess-Control-Allow-Headers: *\\r\\n");
    }
    if method == b"OPTIONS" {
        return format!("HTTP/1.1 204 No Content\\r\\n{cors}Content-Length: 0\\r\\nConnection: close\\r\\n\\r\\n");
    }
    let (status, body) = if method != b"GET" && method != b"HEAD" {
        ("405 Method Not Allowed", String::from("{\\"error\\":\\"method not allowed\\"}"))
    } else if path == b"/" {
        ("200 OK", String::from("{\\"service\\":\\"${name}\\",\\"version\\":\\"1.0.0\\",\\"endpoints\\":[\\"/health\\"]}"))
    } else if path == b"/health" {
        // Health check: Flisk uses this endpoint to check service health
        ("200 OK", String::from("{\\"status\\":\\"ok\\",\\"service\\":\\"${name}\\"}"))
    } else {
        ("404 Not Found", String::from("{\\"error\\":\\"not found\\"}"))
    };
    let length = body.len();
    let shown = if method == b"HEAD" { String::new() } else { body };
    format!("HTTP/1.1 {status}\\r\\n{cors}Content-Type: application/json\\r\\nContent-Length: {length}\\r\\nConnection: close\\r\\n\\r\\n{shown}")
}

fn has_end_of_headers(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i + 3 < bytes.len() {
        if bytes[i] == b'\\r' && bytes[i + 1] == b'\\n' && bytes[i + 2] == b'\\r' && bytes[i + 3] == b'\\n' {
            return true;
        }
        i += 1;
    }
    false
}

fn serve(mut stream: TcpStream) {
    let mut buffer = [0u8; 8192];
    let mut length = 0;
    while length < buffer.len() {
        match stream.read(&mut buffer[length..]) {
            Ok(0) => break,
            Ok(read) => {
                length += read;
                if has_end_of_headers(&buffer[..length]) {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let response = respond(&buffer[..length]);
    let _ = stream.write_all(response.as_bytes());
}

fn main() {
    let port = match std::env::var("PORT") {
        Ok(value) => parse_port(value.as_bytes()),
        Err(_) => 3000,
    };
    // 0.0.0.0 listens on every interface, which Traefik needs inside the container network.
    let listener = TcpListener::bind((Ipv4Addr::new(0, 0, 0, 0), port)).expect("failed to bind the port");
    println!("${name} listening on 0.0.0.0:{port}");
    for stream in listener.incoming() {
        if let Ok(stream) = stream {
            serve(stream);
        }
    }
}
`,
        description: "Generating Rattle backend source",
        emoji: "💻",
      },
    ];
  },
};
