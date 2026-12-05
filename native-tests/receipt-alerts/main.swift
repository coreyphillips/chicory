import Foundation

// Run with swiftc ios/chicory/ReceiptTap.swift native-tests/receipt-alerts/main.swift -o /tmp/receipt-tap-test
let suite = "receipt-tests." + UUID().uuidString
let defaults = UserDefaults(suiteName: suite)!
defer { defaults.removePersistentDomain(forName: suite) }
let warm = ReceiptTap(defaults: defaults)
let enrolled: [AnyHashable: Any] = ["type": "chicory.receipt.v1", "binding": warm.binding]
precondition(warm.record(enrolled, identifier: "first"))
precondition(warm.consume())
precondition(!warm.record(enrolled, identifier: "first"))
precondition(!warm.consume())

// The scene can connect before React or the wallet is unlocked.
precondition(warm.record(enrolled, identifier: "cold"))
let cold = ReceiptTap(defaults: UserDefaults(suiteName: suite)!)
precondition(cold.consume())
precondition(!cold.consume())

// An obsolete alert can remain in Notification Center when pairing changes.
precondition(cold.record(enrolled, identifier: "queued"))
cold.clear()
precondition(!cold.consume())
precondition(cold.binding != enrolled["binding"] as? String)
precondition(!cold.record(enrolled, identifier: "late"))
precondition(!cold.record(["type": "chicory.receipt.v1"], identifier: "missing"))
print("Scoped warm, cold, duplicate and stale receipt taps passed.")
