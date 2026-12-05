import Foundation

/**
 * Compile-only decrypt surface for the extension's host check.
 *
 * Compiled into the `LibSignalClient` test module together with
 * app/modules/tacendum-crypto/tests/prekey-enumeration/LibSignalClientStub.swift,
 * which supplies the store protocols and record types. This file adds only the
 * four names `NotificationService.swift` calls to decrypt. The shipping build
 * never sees it, and nothing here is ever invoked: the host check exercises the
 * pure classification, and every function below traps so the shim can never
 * pass for a cryptographic implementation. The Xcode build is what checks the
 * extension against the real pinned pod.
 */

public final class PreKeySignalMessage {
  public init<Bytes: ContiguousBytes>(bytes: Bytes) throws { fatalError("compile-only shim") }
}

public final class SignalMessage {
  public init<Bytes: ContiguousBytes>(bytes: Bytes) throws { fatalError("compile-only shim") }
}

public func signalDecryptPreKey(
  message: PreKeySignalMessage,
  from address: ProtocolAddress,
  localAddress: ProtocolAddress,
  sessionStore: SessionStore,
  identityStore: IdentityKeyStore,
  preKeyStore: PreKeyStore,
  signedPreKeyStore: SignedPreKeyStore,
  kyberPreKeyStore: KyberPreKeyStore,
  context: StoreContext
) throws -> Data {
  fatalError("compile-only shim")
}

public func signalDecrypt(
  message: SignalMessage,
  from address: ProtocolAddress,
  to localAddress: ProtocolAddress,
  sessionStore: SessionStore,
  identityStore: IdentityKeyStore,
  context: StoreContext
) throws -> Data {
  fatalError("compile-only shim")
}
