import Foundation

/**
 * The notification-service extension's lock-screen classification, run on the
 * host.
 *
 * Compiled together with the REAL `NotificationService.swift` and the files it
 * needs to compile, so what runs here is the shipping `classify`, not a copy of
 * it. Two parts:
 *
 *   1. THE TRANSCRIPT. One body per outcome the extension can produce: the
 *      same bodies app/__tests__/nse.preview.contract.test.ts holds against the
 *      app's own preview rules. That suite proves the app still honours every
 *      claim this file's outcomes rest on; this one proves the extension still
 *      produces them.
 *   2. THE VECTORS, from the JSON files named on the command line, which the
 *      app's jest suites read too: the shared reserved-carrier vectors, and
 *      the JSON edge bodies on which a reader other than JavaScript's could
 *      answer differently. For every body the extension's reserved-carrier
 *      rule declares the kind the app's declares and gives the app's answer;
 *      and a body the app drops as a control signal is silent here, bare or
 *      inside a room message or a device leg, however it is spaced, cut off,
 *      escaped or wrapped.
 *
 * Text that only resembles a control (an upper-case TCM, a space before the
 * colon, a control quoted after other words) is in the transcript: it keeps
 * its words, as it does in the app.
 */

setvbuf(stdout, nil, _IONBF, 0)

var failures = 0
var passes = 0

func check(_ condition: Bool, _ what: String) {
  if condition {
    passes += 1
  } else {
    failures += 1
    print("  ✗ \(what)")
  }
}

/// What a banner may become, in the contract suite's words.
enum Outcome: Equatable, CustomStringConvertible {
  /// Transport: the server's fallback content, untouched, with no preview,
  /// no attribution and no thread.
  case silent
  /// A plain 1:1 body, shown verbatim at `.full`.
  case text
  /// A fixed constant at `.full`.
  case constant(String)
  /// The generic body: the extension shows nothing of the message.
  case generic
  /// The fixed "Mentioned you", for a mention of this device's owner.
  case mention
  /// The agent-text wrapper's own words, 1:1 only.
  case words(String)

  var description: String {
    switch self {
    case .silent: return "silent"
    case .text: return "text"
    case .constant(let shown): return "constant \(shown)"
    case .generic: return "generic"
    case .mention: return "mention"
    case .words(let shown): return "words \(shown)"
    }
  }
}

func matches(
  _ rendered: NotificationService.Rendered,
  _ expected: Outcome,
  body: String
) -> Bool {
  switch expected {
  case .silent:
    return rendered.silent && rendered.shown == nil && rendered.roomId == nil
  case .text:
    return !rendered.silent && !rendered.mentioned && rendered.roomId == nil
      && rendered.shown == body
  case .constant(let shown):
    return !rendered.silent && !rendered.mentioned && rendered.shown == shown
  case .generic:
    return !rendered.silent && !rendered.mentioned && rendered.shown == nil
  case .mention:
    return !rendered.silent && rendered.mentioned && rendered.shown == "Mentioned you"
  case .words(let shown):
    return !rendered.silent && !rendered.mentioned && rendered.roomId == nil
      && rendered.shown == shown
  }
}

/// A string as JSON writes it: what `JSON.stringify` produces for the
/// characters these bodies use.
func json(_ value: String) -> String {
  var out = "\""
  for scalar in value.unicodeScalars {
    switch scalar {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    case "\u{08}": out += "\\b"
    case "\u{0C}": out += "\\f"
    default:
      if scalar.value < 0x20 {
        out += String(format: "\\u%04x", scalar.value)
      } else {
        out.unicodeScalars.append(scalar)
      }
    }
  }
  return out + "\""
}

/// The bodies, in a namespace: top-level names in this file are visible to
/// every file compiled with it, and `read`, for one, is a system call the
/// extension uses.
enum Fixture {
  static let G = "01GGGGGGGGGGGGGGGGGGGGGGGG"
  static let M = "01MMMMMMMMMMMMMMMMMMMMMMMM"
  static let SELF = "01SSSSSSSSSSSSSSSSSSSSSSSS"
  static let RD = "M+TFhub/mmM"
  static let MARK = "\u{FFFC}"

  /// A room message wrapping `b`, field for field as the contract suite builds
  /// it; `extra` is appended raw, for the guard rows.
  static func grpMsg(_ b: String, g: String = G, m: String? = M, extra: String = "") -> String {
    let mField = m.map { ",\"m\":\(json($0))" } ?? ""
    return "{\"tcm\":\"grp.msg\",\"g\":\(json(g))\(mField),\"rd\":\(json(RD)),\"b\":\(json(b))\(extra)}"
  }

  static let image = "{\"tcm\":\"image\",\"att\":\"a\",\"key\":\"k\",\"w\":4,\"h\":3}"
  static let file =
    "{\"tcm\":\"file\",\"att\":\"a\",\"key\":\"k\",\"name\":\"lease.pdf\",\"size\":1024,\"mime\":\"application/pdf\"}"
  static let loc = "{\"tcm\":\"loc\",\"lat\":9.03,\"lng\":38.74}"
  static let react = "{\"tcm\":\"react\",\"ref\":\"m1\",\"ofs\":false,\"emoji\":\"👍\"}"
  static let edit = "{\"tcm\":\"edit\",\"ref\":\"m1\",\"text\":\"better words\"}"
  static let del = "{\"tcm\":\"del\",\"ref\":\"m1\"}"
  static let read = "{\"tcm\":\"read\",\"ids\":[\"m1\"]}"
  static let profile = "{\"tcm\":\"profile\",\"n\":\"Ana\",\"a\":\"\",\"v\":1}"
  static let vault = "{\"tcm\":\"vault\",\"op\":\"del\",\"id\":\"\(M)\",\"n\":1,\"k\":0}"
  static let reply = "{\"tcm\":\"reply\",\"ref\":\"m1\",\"ofs\":false,\"text\":\"yes\"}"
  static let voice = "{\"tcm\":\"voice\",\"att\":\"a\",\"key\":\"k\",\"dur\":3}"
  static let mentionOfMe =
    "{\"tcm\":\"mention\",\"text\":\(json("\(MARK) take a look at this")),\"who\":[\"\(SELF)\"]}"
  static let mentionOfOther =
    "{\"tcm\":\"mention\",\"text\":\(json("\(MARK) take a look at this")),\"who\":[\"\(M)\"]}"
  static let agentMsg = "{\"tcm\":\"msg\",\"text\":\"the build is green\",\"ai\":true}"
}

extension Fixture {
  /// (name, body, the outcome, the room the banner is titled from, if any)
  static let transcript: [(String, String, Outcome, String?)] = [
    ("a plain text", "coffee at nine?", .text, nil),
    ("a text quoting the format mid-sentence", "the app sent me {\"tcm\":\"grp.msg\"} once", .text, nil),
    ("an image", image, .constant("Photo"), nil),
    ("a file", file, .constant("Document"), nil),
    ("a location", loc, .constant("Location"), nil),
    ("a reaction", react, .silent, nil),
    ("an edit", edit, .silent, nil),
    ("a retraction", del, .silent, nil),
    ("a read receipt", read, .silent, nil),
    ("a profile card", profile, .silent, nil),
    ("call signalling, truncated", "{\"tcm\":\"call.offer\",\"sdp\":\"x", .silent, nil),
    ("x., a shape no build has seen", "{\"tcm\":\"x.handoff\",\"p\":{\"deep", .silent, nil),
    ("x., well-formed", "{\"tcm\":\"x.ack\"}", .silent, nil),
    ("x., spaced after the colon", "{\"tcm\": \"x.approval\",\"id\":\"01REQ\"}", .silent, nil),
    ("x., cut off inside its kind after a line feed", "{\"tcm\":\n\"x.edi", .silent, nil),
    (
      "x., spaced, inside a device leg",
      "{\"tcm\":\"dev.msg\",\"m\":\"\(M)\",\"b\":\(json("{\"tcm\": \"x.ack\"}"))}",
      .silent, nil
    ),
    // A wrapper inside a wrapper is no build's conversation: the app treats it
    // as a carrier, so the extension names neither the room nor the sender.
    ("a room message inside a room message", grpMsg(grpMsg("inner")), .silent, nil),
    ("a photo in a room", grpMsg(image), .constant("Photo"), G),
    ("a document in a room", grpMsg(file), .constant("Document"), G),
    ("a location in a room", grpMsg(loc), .constant("Location"), G),
    ("a reaction in a room", grpMsg(react), .silent, nil),
    ("an edit in a room", grpMsg(edit), .silent, nil),
    ("a retraction in a room", grpMsg(del), .silent, nil),
    ("a read receipt in a room", grpMsg(read), .silent, nil),
    ("x. inside a room", grpMsg("{\"tcm\":\"x.ack\"}"), .silent, nil),
    ("call. inside a room", grpMsg("{\"tcm\":\"call.end\"}"), .silent, nil),
    ("words in a room", grpMsg("see you at nine"), .generic, G),
    ("a voice note in a room", grpMsg(voice), .generic, G),
    ("a reply in a room", grpMsg(reply), .generic, G),
    ("a vault change in a room", grpMsg(vault), .generic, G),
    ("a new room", "{\"tcm\":\"grp.new\",\"g\":\"\(G)\",\"nm\":\"Kitchen\",\"ms\":[\"\(M)\"],\"n\":1}", .generic, G),
    ("a roster change", "{\"tcm\":\"grp.roster\",\"g\":\"\(G)\",\"m\":\"\(M)\",\"s\":\"in\",\"n\":1}", .generic, G),
    ("a room deletion", "{\"tcm\":\"grp.del\",\"g\":\"\(G)\",\"n\":1}", .generic, G),
    ("a room timer", "{\"tcm\":\"grp.set\",\"g\":\"\(G)\",\"s\":30,\"n\":1}", .generic, G),
    ("a vault change 1:1", vault, .generic, nil),
    ("a reply 1:1", reply, .generic, nil),
    ("an unknown kind", "{\"tcm\":\"xylophone\"}", .generic, nil),
    ("a mention of me, 1:1", mentionOfMe, .mention, nil),
    ("a mention of me in a room", grpMsg(mentionOfMe), .mention, G),
    ("a mention of somebody else, 1:1", mentionOfOther, .generic, nil),
    ("a mention of somebody else in a room", grpMsg(mentionOfOther), .generic, G),
    ("an agent msg, 1:1", agentMsg, .words("the build is green"), nil),
    ("an agent msg in a room", grpMsg(agentMsg), .generic, G),
    // The strict half of the wire schema: each refuses the whole envelope at
    // the app's parser, so the extension names neither a constant nor a room.
    ("a short g", grpMsg(image, g: "01SHORT"), .generic, nil),
    ("a short m", grpMsg(image, m: "01SHORT"), .generic, nil),
    ("a missing m", grpMsg(image, m: nil), .generic, nil),
    ("an empty body", grpMsg(""), .generic, nil),
    ("an oversized body", grpMsg(String(repeating: "a", count: 20_001)), .generic, nil),
    (
      "another room envelope inside a room message",
      grpMsg("{\"tcm\":\"grp.new\",\"g\":\"\(G)\",\"nm\":\"Kitchen\",\"ms\":[\"\(M)\"],\"n\":1}"),
      .generic, nil
    ),
    ("a negative sq", grpMsg(image, extra: ",\"sq\":-1"), .generic, nil),
    ("a fractional sq", grpMsg(image, extra: ",\"sq\":1.5"), .generic, nil),
    ("a boolean sq", grpMsg(image, extra: ",\"sq\":true"), .generic, nil),
    ("a mention of nobody", "{\"tcm\":\"mention\",\"text\":\(json("\(MARK) hi")),\"who\":[]}", .generic, nil),
    ("a mention with no words", "{\"tcm\":\"mention\",\"text\":\"\",\"who\":[\"\(SELF)\"]}", .generic, nil),
    ("a msg with no words", "{\"tcm\":\"msg\",\"text\":\"\",\"ai\":true}", .generic, nil),
    ("a msg whose words are an envelope", "{\"tcm\":\"msg\",\"text\":\"{\\\"tcm\\\":\\\"shot\\\"}\",\"ai\":true}", .generic, nil),
    ("the unparseable-sentinel residual", "{\"tcm\":\"broken", .generic, nil),
    // Text that only looks like a control is text: no build reads it as
    // structure, so its words show exactly as any other words do.
    ("upper-case TCM is text", "{\"TCM\":\"x.approval\",\"id\":\"01REQ\"}", .text, nil),
    ("a space before the colon is text", "{\"tcm\" :\"x.approval\"}", .text, nil),
    ("a control quoted after other words is text", "it said {\"tcm\":\"x.approval\"} and stopped", .text, nil),
  ]
}

print("the transcript: \(Fixture.transcript.count) bodies")
for (name, body, expected, room) in Fixture.transcript {
  let rendered = NotificationService.classify(body, selfId: Fixture.SELF)
  check(
    matches(rendered, expected, body: body) && rendered.roomId == room,
    "\(name): expected \(expected)\(room.map { " in room \($0)" } ?? ""), got silent=\(rendered.silent) shown=\(rendered.shown ?? "nil") room=\(rendered.roomId ?? "nil") mentioned=\(rendered.mentioned)"
  )
}

/// A vector file: the rule's own statement, its nesting bound, and one body
/// per case, each with the app's answers.
struct VectorFile: Decodable {
  struct Vector: Decodable {
    let name: String
    let body: String
    let reserved: Bool
    let kind: String?
  }
  let maxWrappers: Int
  let vectors: [Vector]
}

let vectorPaths = Array(CommandLine.arguments.dropFirst())
guard !vectorPaths.isEmpty else {
  print("usage: verify-nse-carriers <vector file>...")
  exit(2)
}
for vectorPath in vectorPaths {
  guard let vectorData = FileManager.default.contents(atPath: vectorPath),
        let vectorFile = try? JSONDecoder().decode(VectorFile.self, from: vectorData),
        !vectorFile.vectors.isEmpty
  else {
    print("CANNOT RUN: \(vectorPath) is not a vector file")
    exit(2)
  }
  print("\(URL(fileURLWithPath: vectorPath).lastPathComponent): \(vectorFile.vectors.count) bodies")
  check(
    vectorFile.maxWrappers == NotificationService.reservedCarrierMaxWrappers,
    "the nesting bound \(vectorFile.maxWrappers) is the extension's \(NotificationService.reservedCarrierMaxWrappers)"
  )
  for vector in vectorFile.vectors {
    // The rule itself, compared with the app's on every body: the kind its
    // reader declares, and its answer.
    let declared = NotificationService.readDeclaredKind(Array(vector.body.utf16))
    check(
      declared?.kind == vector.kind.map { Array($0.utf16) },
      "\(vector.name): declared kind \(declared.map { String(decoding: $0.kind, as: UTF16.self) } ?? "none"), the app's \(vector.kind ?? "none")"
    )
    check(
      NotificationService.isReservedCarrier(vector.body) == vector.reserved,
      "\(vector.name): the rule answers \(!vector.reserved), the app's \(vector.reserved)"
    )
  }
  for vector in vectorFile.vectors where vector.reserved {
    // A body the app drops as a control is silent here: no preview, no
    // attribution, no thread. Bare, and as the body of a room message or a
    // device leg, which the rule looks through (or, past its bound, counts
    // as a carrier anyway).
    let lanes: [(String, String)] = [
      ("bare", vector.body),
      ("in a room message", Fixture.grpMsg(vector.body)),
      ("in a device leg", "{\"tcm\":\"dev.msg\",\"m\":\(json(Fixture.M)),\"b\":\(json(vector.body))}"),
    ]
    for (lane, body) in lanes {
      let rendered = NotificationService.classify(body, selfId: Fixture.SELF)
      check(
        matches(rendered, .silent, body: body),
        "\(vector.name), \(lane): expected silent, got silent=\(rendered.silent) shown=\(rendered.shown ?? "nil") room=\(rendered.roomId ?? "nil")"
      )
    }
  }
}

print("\(passes) passed, \(failures) failed")
exit(failures == 0 ? 0 : 1)
