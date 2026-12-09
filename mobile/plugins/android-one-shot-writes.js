// Android: React Native's HTTP client (OkHttp, retryOnConnectionFailure on by default) resends a
// request whose response was lost on a reused connection. For a command guarded only by If-Match
// (the month lock) the resend is refused and the screen reported a refusal although the first
// request had been applied. Every write — any method but GET and HEAD, with a body or without one
// (a DELETE) — therefore goes out once, on a connection of its own: never on a pooled connection
// the server may already have closed (whose failure only a resend could absorb), and never resent
// by the client once it started (one-shot body; a write without a body gets an empty one-shot
// body, since OkHttp would otherwise retry it after it was sent); a connection that fails before
// anything was sent is still retried. Reads keep the pool and its stale-connection retry. A lost
// write response reaches the app as an unknown outcome, which it recovers explicitly (identical
// request and key, or a read). The write goes out as a call of its own, which React Native does not
// know: cancelling the app's call (an abort, the session ending) cancels it through the client's
// event listener, until the write's answer was read to its end or closed (the app reads that body
// through the write's call, after the answer's headers came in).
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withMainApplication } = require('expo/config-plugins');

const interceptor = (pkg) => `package ${pkg}

import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.EventListener
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSink
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer

/**
 * A write (every method but GET and HEAD, with or without a body) is sent at most once, on a fresh
 * connection: a failure after it started reaches the app as an unknown outcome instead of being
 * resent (only a failure to connect is retried). It goes out as a call of its own: cancelling the
 * app's call cancels it too (\`cancellation\`, the app client's event listener), until its answer's
 * body was read to its end or closed.
 */
class OneShotWrites : Interceptor {
  private val writes: OkHttpClient =
    OkHttpClientProvider.createClientBuilder()
      .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
      .build()

  /**
   * The write each call of the app's client started, until its answer's body is read or closed, or
   * the app cancels that call.
   */
  private val started = ConcurrentHashMap<Call, Call>()

  /**
   * On the app's client: a call it cancels (an abort, the session ending) cancels its write, and its
   * link goes then, even if the answer's body was never read nor closed.
   */
  val cancellation: EventListener =
    object : EventListener() {
      override fun canceled(call: Call) {
        started.remove(call)?.cancel()
      }
    }

  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    if (request.method == "GET" || request.method == "HEAD") return chain.proceed(request)
    // A write without a body (a DELETE) is not one-shot by itself: OkHttp could still resend it.
    val body = request.body ?: ByteArray(0).toRequestBody(null)
    val once = request.newBuilder().method(request.method, OneShotBody(body)).build()
    val app = chain.call()
    val write = writes.newCall(once)
    started[app] = write
    val response =
      try {
        // Cancelled before its write was linked to it: the write is cancelled too.
        if (app.isCanceled()) write.cancel()
        write.execute()
      } catch (error: Throwable) {
        started.remove(app, write)
        throw error
      }
    // The app reads the answer's body through the write's call: the link stays until that body is
    // read to its end or closed, so a cancel while it still comes in ends the read too.
    val answer = response.body ?: return response.also { started.remove(app, write) }
    return response.newBuilder().body(LinkedBody(answer) { started.remove(app, write) }).build()
  }
}

/** A write's answer body: \`done\` runs once, when it was read to its end, failed or was closed. */
private class LinkedBody(private val delegate: ResponseBody, done: () -> Unit) : ResponseBody() {
  private val source: BufferedSource =
    object : ForwardingSource(delegate.source()) {
        private val finished = AtomicBoolean(false)

        private fun finish() {
          if (finished.compareAndSet(false, true)) done()
        }

        override fun read(sink: Buffer, byteCount: Long): Long {
          val read =
            try {
              super.read(sink, byteCount)
            } catch (error: IOException) {
              finish()
              throw error
            }
          if (read == -1L) finish()
          return read
        }

        override fun close() {
          finish()
          super.close()
        }
      }
      .buffer()

  override fun contentType(): MediaType? = delegate.contentType()

  override fun contentLength(): Long = delegate.contentLength()

  override fun source(): BufferedSource = source
}

private class OneShotBody(private val delegate: RequestBody) : RequestBody() {
  override fun contentType(): MediaType? = delegate.contentType()

  override fun contentLength(): Long = delegate.contentLength()

  override fun writeTo(sink: BufferedSink) = delegate.writeTo(sink)

  override fun isDuplex(): Boolean = delegate.isDuplex()

  override fun isOneShot(): Boolean = true
}
`;

const factory = `    // Writes go out once on a fresh connection (never resent); reads keep the pool and its retry.
    // A write the app cancels is cancelled on its own connection too.
    OkHttpClientProvider.setOkHttpClientFactory {
      val writes = OneShotWrites()
      OkHttpClientProvider.createClientBuilder(applicationContext)
        .addInterceptor(writes)
        .eventListener(writes.cancellation)
        .build()
    }
`;
/** What an earlier version of this plugin wrote: replaced on the next prebuild. */
const previous = `    // Writes go out once on a fresh connection (never resent); reads keep the pool and its retry.
    OkHttpClientProvider.setOkHttpClientFactory {
      OkHttpClientProvider.createClientBuilder(applicationContext)
        .addInterceptor(OneShotWrites())
        .build()
    }
`;

module.exports = function withAndroidOneShotWrites(config) {
  const withInterceptor = withDangerousMod(config, [
    'android',
    async (current) => {
      const pkg = current.android?.package;
      if (!pkg) throw new Error('android.package is required for the one-shot writes plugin.');
      const dir = path.join(
        current.modRequest.platformProjectRoot,
        'app/src/main/java',
        ...pkg.split('.'),
      );
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'OneShotWrites.kt'), interceptor(pkg));
      return current;
    },
  ]);
  return withMainApplication(withInterceptor, (current) => {
    if (current.modResults.language !== 'kt')
      throw new Error('The one-shot writes plugin expects a Kotlin MainApplication.');
    let source = current.modResults.contents;
    if (source.includes(previous)) source = source.replace(previous, factory);
    else if (!source.includes(factory)) {
      if (source.includes('OneShotWrites'))
        throw new Error('MainApplication has a one-shot writes factory this plugin does not know.');
      source = source.replace(
        'import android.app.Application\n',
        'import android.app.Application\nimport com.facebook.react.modules.network.OkHttpClientProvider\n',
      );
      source = source.replace('    super.onCreate()\n', `    super.onCreate()\n${factory}`);
      if (!source.includes(factory))
        throw new Error('MainApplication.onCreate was not found for the one-shot writes plugin.');
    }
    current.modResults.contents = source;
    return current;
  });
};
