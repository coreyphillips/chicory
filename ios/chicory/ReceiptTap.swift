import Foundation

// APNs tokens identify the app installation. This random value identifies a single enrollment.
struct ReceiptTap {
  let defaults: UserDefaults
  private let key = "receiptAlerts.binding"
  private let pending = "receiptAlerts.pendingTap"
  private let last = "receiptAlerts.lastTap"

  var binding: String {
    if let value = defaults.string(forKey: key) { return value }
    let value = UUID().uuidString.lowercased()
    defaults.set(value, forKey: key)
    return value
  }

  func matches(_ info: [AnyHashable: Any]) -> Bool {
    guard info["type"] as? String == "chicory.receipt.v1", let value = info["binding"] as? String else { return false }
    return value == defaults.string(forKey: key)
  }

  func record(_ info: [AnyHashable: Any], identifier: String) -> Bool {
    guard matches(info), defaults.string(forKey: last) != identifier else { return false }
    defaults.set(identifier, forKey: last)
    defaults.set(binding, forKey: pending)
    return true
  }

  func consume() -> Bool {
    guard let value = defaults.string(forKey: pending) else { return false }
    defaults.removeObject(forKey: pending)
    return value == defaults.string(forKey: key)
  }

  func clear() {
    for entry in [key, pending, last] { defaults.removeObject(forKey: entry) }
  }
}
