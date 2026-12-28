import com.metrolist.innertubex.InnerTube
import com.metrolist.innertubex.extraction.AudioQuality
import com.metrolist.innertubex.extraction.ContentHints
import com.metrolist.innertubex.extraction.PlayableStream
import com.metrolist.innertubex.extraction.YouTubeStreams
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*

private val codec = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }
private fun say(answer: JsonObject) { println(answer); System.out.flush() }

/** Lets song-test ask InnerTubeX for songs, one line of JSON each. */
fun main() = runBlocking {
    val client = HttpClient(OkHttp) {
        expectSuccess = false
        install(ContentNegotiation) { json(codec) }
        install(HttpTimeout) { requestTimeoutMillis = 60000; connectTimeoutMillis = 30000; socketTimeoutMillis = 60000 }
    }
    val streams = YouTubeStreams(InnerTube(client))
    // Plain files only: song-test can't read YouTube's segmented forms
    val hints = ContentHints().withStreamCapabilities(allowHls = false, allowSabr = false)
    runCatching { streams.prewarm(hints) }
    say(buildJsonObject { put("ready", true) })
    while (true) {
        val question = codec.parseToJsonElement(readlnOrNull() ?: break).jsonObject
        say(buildJsonObject {
            put("id", question.getValue("id"))
            try {
                val refused = question["without"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.toSet()
                val found = streams.resolve(question.getValue("videoId").jsonPrimitive.content, hints, AudioQuality.AUTO, refused)
                check(found is PlayableStream.Direct) { "not a plain file" }
                put("url", found.audioUrl)
                put("size", found.stream.contentLengthBytes)
                put("userAgent", found.stream.headers.entries.find { it.key.equals("User-Agent", true) }?.value)
                put("how", found.stream.profileId)
            } catch (error: Exception) {
                put("error", (error.message ?: error.toString()).take(200))
            }
        })
    }
    System.exit(0)
}
