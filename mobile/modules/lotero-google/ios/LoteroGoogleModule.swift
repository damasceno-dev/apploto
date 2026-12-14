import ExpoModulesCore
import GoogleSignIn
import UIKit

public final class LoteroGoogleModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LoteroGoogle")
    Function("isConfigured") { (serverClientId: String) in
      !serverClientId.isEmpty &&
        Bundle.main.object(forInfoDictionaryKey: "GIDClientID") is String &&
        Bundle.main.object(forInfoDictionaryKey: "GIDServerClientID") as? String == serverClientId
    }
    AsyncFunction("authorize") { (serverClientId: String, nonce: String, promise: Promise) in
      guard let clientId = Bundle.main.object(forInfoDictionaryKey: "GIDClientID") as? String,
            Bundle.main.object(forInfoDictionaryKey: "GIDServerClientID") as? String == serverClientId,
            let controller = self.appContext?.utilities?.currentViewController() else {
        promise.resolve(["kind": "unavailable"])
        return
      }
      let provider = GIDSignIn.sharedInstance
      provider.configuration = GIDConfiguration(clientID: clientId, serverClientID: serverClientId)
      provider.signIn(withPresenting: controller, hint: nil, additionalScopes: nil, nonce: nonce) { result, error in
        let token = result?.user.idToken?.tokenString
        provider.signOut()
        if let token, !token.isEmpty {
          promise.resolve(["kind": "authorized", "idToken": token])
        } else if let error = error as NSError?, error.code == GIDSignInError.canceled.rawValue {
          promise.resolve(["kind": "cancelled"])
        } else {
          promise.resolve(["kind": "failed"])
        }
      }
    }.runOnQueue(.main)
  }
}

public final class LoteroGoogleSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    GIDSignIn.sharedInstance.handle(url)
  }
}
