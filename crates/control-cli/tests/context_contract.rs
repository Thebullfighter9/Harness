use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

use serde::Serialize;
use serde_json::{Value, json};

struct HostProcess {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    captured: Vec<Value>,
}

impl HostProcess {
    fn start() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
            .args(["host", "--stdio"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("context contract host should start");
        let stdin = child.stdin.take().expect("host stdin");
        let stdout = BufReader::new(child.stdout.take().expect("host stdout"));
        Self {
            child: Some(child),
            stdin: Some(stdin),
            stdout,
            captured: Vec::new(),
        }
    }

    fn request(&mut self, request: impl Serialize) -> Value {
        let request = serde_json::to_value(request).expect("serialize host request");
        let id = request["id"].as_u64().expect("request id");
        let stdin = self.stdin.as_mut().expect("open host stdin");
        writeln!(stdin, "{request}").expect("write host request");
        stdin.flush().expect("flush host request");
        loop {
            let mut line = String::new();
            assert!(
                self.stdout.read_line(&mut line).expect("read host output") > 0,
                "host closed before response {id}"
            );
            let value: Value =
                serde_json::from_str(line.trim_end()).expect("host output must be JSON");
            self.captured.push(value.clone());
            if value.get("id") == Some(&Value::from(id)) {
                return value;
            }
        }
    }

    fn finish(mut self) {
        drop(self.stdin.take());
        let mut remainder = String::new();
        self.stdout
            .read_to_string(&mut remainder)
            .expect("drain host output");
        self.captured.extend(
            remainder
                .lines()
                .map(|line| serde_json::from_str(line).expect("remaining host line must be JSON")),
        );
        let output = self
            .child
            .take()
            .expect("host child")
            .wait_with_output()
            .expect("host should stop");
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
    }
}

impl Drop for HostProcess {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut()
            && child.try_wait().ok().flatten().is_none()
        {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn initialize(id: u64, version: &str) -> Value {
    let capabilities = if version == "1.1" {
        json!({
            "notifications": true,
            "cancellation": true,
            "contextReadOnly": true,
            "required": ["notifications", "cancellation", "context_read_only"]
        })
    } else {
        json!({
            "notifications": true,
            "cancellation": true,
            "required": ["notifications", "cancellation"]
        })
    };
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": version,
            "clientName": "rbx-control-desktop",
            "clientVersion": "context-contract-test",
            "capabilities": capabilities
        }
    })
}

fn request(id: u64, method: &str, params: impl Serialize) -> Value {
    let params = serde_json::to_value(params).expect("serialize request parameters");
    json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params})
}

fn assert_no_absolute_paths(value: &Value) {
    match value {
        Value::String(text) => {
            let bytes = text.as_bytes();
            let windows_drive = bytes.windows(3).enumerate().any(|(index, window)| {
                (index == 0 || !bytes[index - 1].is_ascii_alphanumeric())
                    && window[0].is_ascii_alphabetic()
                    && window[1] == b':'
                    && matches!(window[2], b'/' | b'\\')
            });
            assert!(!windows_drive, "public context result leaked a drive path");
            assert!(
                !text.contains("\\\\"),
                "public context result leaked a UNC path"
            );
            assert!(
                !text.starts_with('/') && !text.starts_with("file:"),
                "public context result leaked an absolute path"
            );
        }
        Value::Array(items) => items.iter().for_each(assert_no_absolute_paths),
        Value::Object(object) => object.values().for_each(assert_no_absolute_paths),
        _ => {}
    }
}

#[test]
fn v1_0_identity_and_method_surface_remain_exact() {
    let mut host = HostProcess::start();
    let initialized = host.request(initialize(1, "1.0"));
    assert_eq!(initialized["result"]["protocolVersion"], "1.0");
    assert_eq!(
        initialized["result"]["protocolFingerprint"],
        roblox_control::host::protocol_fingerprint()
    );
    assert_eq!(
        initialized["result"]["implementedCapabilities"],
        json!(["notifications", "cancellation", "read_only_observation"])
    );
    let unavailable = host.request(request(
        2,
        "context/routes",
        json!({"projectToken":"prj_0000000000000000"}),
    ));
    assert_eq!(unavailable["error"]["code"], -32601);
    assert_eq!(
        unavailable["error"]["data"]["code"],
        "RBX_HOST_METHOD_NOT_FOUND"
    );
    let health = host.request(request(3, "health/get", json!({})));
    assert_eq!(health["result"]["protocolVersion"], "1.0");
    assert_eq!(
        host.request(request(4, "shutdown", json!({})))["result"]["accepted"],
        true
    );
    host.finish();
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "the end-to-end contract keeps negotiation, every new method, bounds, and path safety together"
)]
fn v1_1_context_methods_are_bounded_tokenized_and_path_safe() {
    let mut host = HostProcess::start();
    let initialized = host.request(initialize(1, "1.1"));
    assert_eq!(initialized["result"]["protocolVersion"], "1.1");
    assert_eq!(
        initialized["result"]["implementedCapabilities"],
        json!([
            "notifications",
            "cancellation",
            "read_only_observation",
            "context_read_only"
        ])
    );

    let projects = host.request(request(2, "projects/list", json!({})));
    let project_token = projects["result"]["projects"][0]["token"]
        .as_str()
        .expect("a project token")
        .to_owned();
    let routes = host.request(request(
        3,
        "context/routes",
        json!({"projectToken":project_token, "limit":50}),
    ));
    assert!(
        routes["result"]["routes"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
    );
    assert_eq!(routes["result"]["projectToken"], project_token);

    let resolved = host.request(request(
        4,
        "context/resolve",
        json!({
            "projectToken":project_token,
            "question":"How should the host protocol route a read-only context request?\nInclude the required tests."
        }),
    ));
    let result = &resolved["result"];
    assert_eq!(
        result["question"],
        "How should the host protocol route a read-only context request?\nInclude the required tests."
    );
    for field in [
        "classification",
        "routes",
        "entities",
        "documents",
        "sections",
        "codeSearches",
        "tests",
        "officialSources",
        "conflicts",
        "unknowns",
        "verificationState",
        "estimatedContextBytes",
        "currentCapabilities",
        "currentLimitations",
    ] {
        assert!(result.get(field).is_some(), "missing resolve field {field}");
    }
    assert!(
        result["routes"]
            .as_array()
            .is_some_and(|items| items.len() <= 8)
    );
    assert!(
        result["entities"]
            .as_array()
            .is_some_and(|items| items.len() <= 4)
    );
    assert!(
        result["documents"]
            .as_array()
            .is_some_and(|items| items.len() <= 8)
    );
    assert!(
        result["sections"]
            .as_array()
            .is_some_and(|items| items.len() <= 12)
    );
    assert!(
        result["estimatedContextBytes"]
            .as_u64()
            .is_some_and(|size| size <= 65_536)
    );
    assert!(serde_json::to_vec(result).is_ok_and(|serialized| serialized.len() <= 65_536));
    assert!(
        result["currentCapabilities"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(
                result["currentLimitations"]
                    .as_array()
                    .into_iter()
                    .flatten(),
            )
            .all(|item| item.as_str().is_some_and(|text| text.len() <= 256))
    );

    let document_token = result["documents"][0]["token"]
        .as_str()
        .expect("resolved document token")
        .to_owned();
    let document = host.request(request(
        5,
        "context/document/get",
        json!({"projectToken":project_token, "documentToken":document_token}),
    ));
    assert_eq!(document["result"]["documentToken"], document_token);
    assert!(
        document["result"]["content"]
            .as_str()
            .is_some_and(|content| content.len() <= 4_096)
    );

    let search = host.request(request(
        6,
        "context/search",
        json!({"projectToken":project_token, "query":"host protocol", "limit":20}),
    ));
    assert!(
        search["result"]["matches"]
            .as_array()
            .is_some_and(|items| items.len() <= 20)
    );
    let sources = host.request(request(
        7,
        "context/source/status",
        json!({"projectToken":project_token, "limit":20}),
    ));
    assert_eq!(sources["result"]["onlineAvailable"], false);

    let platform = host.request(request(
        8,
        "context/resolve",
        json!({"projectToken":project_token, "question":"Is this Roblox API deprecated?"}),
    ));
    let official_sources = platform["result"]["officialSources"]
        .as_array()
        .expect("platform resolve official sources");
    assert!(!official_sources.is_empty());
    assert!(official_sources.iter().all(|source| {
        matches!(
            source["verificationState"].as_str(),
            Some("verified" | "partial" | "requires_verification" | "unknown")
        )
    }));

    let path_token = host.request(request(
        9,
        "context/document/get",
        json!({"projectToken":project_token, "documentToken":"C:\\private\\document.md"}),
    ));
    assert_eq!(path_token["error"]["code"], -32018);
    assert_eq!(
        path_token["error"]["data"]["code"],
        "RBX_CONTEXT_TOKEN_INVALID"
    );
    let entity_path = host.request(request(
        10,
        "context/entity/get",
        json!({"projectToken":project_token, "entityToken":"../entity.json"}),
    ));
    assert_eq!(entity_path["error"]["code"], -32018);

    let invalid_project = host.request(request(
        11,
        "context/routes",
        json!({"projectToken":"prj_0000000000000000"}),
    ));
    assert_eq!(invalid_project["error"]["code"], -32018);
    let oversized = host.request(request(
        12,
        "context/resolve",
        json!({"projectToken":project_token, "question":"x".repeat(1025)}),
    ));
    assert_eq!(oversized["error"]["code"], -32602);
    assert_eq!(
        oversized["error"]["data"]["code"],
        "RBX_CONTEXT_INVALID_PARAMS"
    );
    let leading_punctuation_id = host.request(request(
        13,
        "context/source/status",
        json!({"projectToken":project_token, "sourceId":".roblox-source"}),
    ));
    assert_eq!(leading_punctuation_id["error"]["code"], -32602);
    assert_eq!(
        leading_punctuation_id["error"]["data"]["code"],
        "RBX_CONTEXT_INVALID_PARAMS"
    );
    for (id, source_id) in [
        (14, "project_0123456789abcdef"),
        (15, "01234567-89ab-cdef-0123-456789abcdef"),
    ] {
        let colliding_id = host.request(request(
            id,
            "context/source/status",
            json!({"projectToken":project_token, "sourceId":source_id}),
        ));
        assert_eq!(colliding_id["error"]["code"], -32602);
        assert_eq!(
            colliding_id["error"]["data"]["code"],
            "RBX_CONTEXT_INVALID_PARAMS"
        );
    }
    let explicit_null = host.request(request(
        16,
        "context/routes",
        json!({"projectToken":project_token, "limit":null}),
    ));
    assert_eq!(explicit_null["error"]["code"], -32602);

    assert_no_absolute_paths(result);
    assert_no_absolute_paths(&document["result"]);
    assert_no_absolute_paths(&search["result"]);
    assert_no_absolute_paths(&sources["result"]);
    assert_no_absolute_paths(&platform["result"]);
    assert_eq!(
        host.request(request(17, "shutdown", json!({})))["result"]["accepted"],
        true
    );
    host.finish();
}

#[test]
fn v1_1_capability_and_version_negotiation_fail_closed() {
    let mut host = HostProcess::start();
    let missing = host.request(json!({
        "jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
            "protocolVersion":"1.1", "clientName":"rbx-control-desktop",
            "clientVersion":"context-contract-test", "capabilities":{
                "notifications":true, "cancellation":true, "contextReadOnly":false,
                "required":["notifications", "cancellation"]
            }
        }
    }));
    assert_eq!(
        missing["error"]["data"]["code"],
        "RBX_HOST_CAPABILITY_UNSUPPORTED"
    );
    let future = host.request(initialize(2, "1.2"));
    assert_eq!(
        future["error"]["data"]["code"],
        "RBX_HOST_PROTOCOL_INCOMPATIBLE"
    );
    let v1_additive = host.request(json!({
        "jsonrpc":"2.0", "id":3, "method":"initialize", "params":{
            "protocolVersion":"1.0", "clientName":"rbx-control-desktop",
            "clientVersion":"context-contract-test", "capabilities":{
                "notifications":true, "cancellation":true, "contextReadOnly":false,
                "required":["notifications", "cancellation"]
            }
        }
    }));
    assert_eq!(v1_additive["error"]["code"], -32602);
    assert_eq!(
        v1_additive["error"]["data"]["code"],
        "RBX_HOST_INVALID_PARAMS"
    );
    let v1_additive_null = host.request(json!({
        "jsonrpc":"2.0", "id":4, "method":"initialize", "params":{
            "protocolVersion":"1.0", "clientName":"rbx-control-desktop",
            "clientVersion":"context-contract-test", "capabilities":{
                "notifications":true, "cancellation":true, "contextReadOnly":null,
                "required":["notifications", "cancellation"]
            }
        }
    }));
    assert_eq!(v1_additive_null["error"]["code"], -32602);
    assert_eq!(
        v1_additive_null["error"]["data"]["code"],
        "RBX_HOST_INVALID_PARAMS"
    );
    assert!(host.request(initialize(5, "1.0"))["result"].is_object());
    assert_eq!(
        host.request(request(6, "shutdown", json!({})))["result"]["accepted"],
        true
    );
    host.finish();
}
