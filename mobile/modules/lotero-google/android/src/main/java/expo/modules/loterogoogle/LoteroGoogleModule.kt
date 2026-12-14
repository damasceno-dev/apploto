package expo.modules.loterogoogle

import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class LoteroGoogleModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LoteroGoogle")
    Function("isConfigured") { serverClientId: String -> serverClientId.isNotBlank() }
    AsyncFunction("authorize") Coroutine { serverClientId: String, nonce: String ->
      withContext(Dispatchers.Main) {
        val activity = appContext.currentActivity
          ?: return@withContext mapOf("kind" to "unavailable")
        try {
          val option = GetSignInWithGoogleOption.Builder(serverClientId).setNonce(nonce).build()
          val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
          val credential = CredentialManager.create(activity).getCredential(activity, request).credential
          if (credential is CustomCredential &&
              credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
            val token = GoogleIdTokenCredential.createFrom(credential.data).idToken
            mapOf("kind" to "authorized", "idToken" to token)
          } else {
            mapOf("kind" to "failed")
          }
        } catch (error: CancellationException) {
          throw error
        } catch (_: GetCredentialCancellationException) {
          mapOf("kind" to "cancelled")
        } catch (_: GetCredentialProviderConfigurationException) {
          mapOf("kind" to "unavailable")
        } catch (_: GetCredentialUnsupportedException) {
          mapOf("kind" to "unavailable")
        } catch (_: Exception) {
          mapOf("kind" to "failed")
        }
      }
    }
  }
}
