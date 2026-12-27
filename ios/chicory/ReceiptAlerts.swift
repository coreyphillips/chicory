import UIKit
import UserNotifications
import React

// All pairing and token changes run on the main queue, including the APNs callbacks.
final class ReceiptNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
  static let shared = ReceiptNotificationDelegate()
  private let defaults = UserDefaults.standard
  private let scopeKey = "receiptAlerts.pairedScope"
  private let taps = ReceiptTap(defaults: .standard)
  private var requesting: String?
  private var token: String?
  private var registrationError: String?
  private var scope: String? { defaults.string(forKey: scopeKey) }
  private func removal(_ scope: String) -> String { "receiptAlerts.remove." + scope }

  func start() {
    UNUserNotificationCenter.current().delegate = self
    if let scope { refresh(scope) }
  }

  func registered(_ data: Data) {
    guard scope != nil else { return }
    token = data.map { String(format: "%02x", $0) }.joined()
    registrationError = nil
    changed()
  }

  func registrationFailed() {
    guard scope != nil else { return }
    token = nil
    registrationError = "Apple could not register this phone. Reopen Chicory to retry."
    changed()
  }

  func enable(_ selected: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard scope == nil || scope == selected else {
      reject("SESSION", "Turn off payment notifications in your other paired wallet first.", nil)
      return
    }
    guard requesting == nil else {
      reject("SESSION", "Finish the current notification setup first.", nil)
      return
    }
    requesting = selected
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, error in
      DispatchQueue.main.async {
        guard self.requesting == selected else {
          reject("CANCELLED", "Notification setup cancelled.", nil)
          return
        }
        self.requesting = nil
        guard error == nil && granted else {
          reject("PERMISSION", "Allow Chicory alerts in iOS Settings.", error)
          return
        }
        self.defaults.set(selected, forKey: self.scopeKey)
        _ = self.taps.binding
        self.defaults.removeObject(forKey: self.removal(selected))
        self.registrationError = nil
        UIApplication.shared.registerForRemoteNotifications()
        resolve(nil)
      }
    }
  }

  func refresh(_ selected: String) {
    guard scope == selected else { return }
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      DispatchQueue.main.async {
        guard self.scope == selected else { return }
        if settings.authorizationStatus == .denied {
          self.disable(selected, pending: true)
        } else {
          UIApplication.shared.registerForRemoteNotifications()
        }
      }
    }
  }

  func read(_ selected: String) -> [String: Any] {
    var state: [String: Any] = ["enabled": scope == selected, "removePending": defaults.bool(forKey: removal(selected))]
    guard scope == selected else { return state }
    state["tap"] = taps.consume()
    if let token, let environment = Bundle.main.object(forInfoDictionaryKey: "ChicoryAPNsEnvironment") as? String,
       ["development", "production"].contains(environment) {
      state["subscription"] = ["provider": "apns", "token": token, "environment": environment, "binding": taps.binding]
    }
    if let registrationError { state["error"] = registrationError }
    return state
  }

  func disable(_ selected: String, pending: Bool) {
    if requesting == selected { requesting = nil }
    if scope == selected {
      defaults.removeObject(forKey: scopeKey)
      defaults.set(pending, forKey: removal(selected))
      taps.clear()
      token = nil
      registrationError = nil
      UIApplication.shared.unregisterForRemoteNotifications()
      UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }
    if !pending { acknowledge(selected) }
  }

  func acknowledge(_ selected: String) { defaults.removeObject(forKey: removal(selected)) }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    DispatchQueue.main.async {
      let isReceipt = self.taps.matches(notification.request.content.userInfo)
      completionHandler(self.scope != nil && isReceipt ? [.banner, .list, .sound] : [])
    }
  }

  private func changed() { NotificationCenter.default.post(name: Notification.Name("ChicoryReceiptChanged"), object: nil) }

  func tapped(_ response: UNNotificationResponse) {
    let request = response.notification.request
    guard scope != nil, response.actionIdentifier == UNNotificationDefaultActionIdentifier,
          taps.record(request.content.userInfo, identifier: request.identifier) else { return }
    changed()
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void) {
    DispatchQueue.main.async {
      self.tapped(response)
      completionHandler()
    }
  }
}

@objc(ChicoryReceiptAlerts)
final class ChicoryReceiptAlerts: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc var methodQueue: DispatchQueue { .main }

  @objc(read:resolve:reject:)
  func read(_ scope: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(ReceiptNotificationDelegate.shared.read(scope))
  }

  @objc(enable:vapid:resolve:reject:)
  func enable(_ scope: String, vapid: String?, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    ReceiptNotificationDelegate.shared.enable(scope, resolve: resolve, reject: reject)
  }

  @objc(resume:vapid:resolve:reject:)
  func resume(_ scope: String, vapid: String?, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    ReceiptNotificationDelegate.shared.refresh(scope)
    resolve(nil)
  }

  @objc(disable:pending:resolve:reject:)
  func disable(_ scope: String, pending: Bool, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    ReceiptNotificationDelegate.shared.disable(scope, pending: pending)
    resolve(nil)
  }

  @objc(acknowledge:resolve:reject:)
  func acknowledge(_ scope: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    ReceiptNotificationDelegate.shared.acknowledge(scope)
    resolve(nil)
  }
}
