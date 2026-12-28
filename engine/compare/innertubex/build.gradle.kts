// Builds InnerTubeX from its source, without the Android parts, so song-test can ask it for songs:
// gradle install -Pinnertubex=FOLDER, with the source of github.com/MetrolistGroup/innertubex in FOLDER.
plugins {
    kotlin("multiplatform") version "2.5.0"
    kotlin("plugin.serialization") version "2.5.0"
}
val source = file(providers.gradleProperty("innertubex").get()).resolve("src")
kotlin {
    jvm("desktop") { compilerOptions { freeCompilerArgs.add("-Xexpect-actual-classes") } }
    sourceSets {
        all {
            languageSettings.optIn("kotlin.RequiresOptIn")
            languageSettings.optIn("kotlin.ExperimentalStdlibApi")
        }
        commonMain {
            kotlin.srcDir(source.resolve("commonMain/kotlin"))
            dependencies {
                api("io.ktor:ktor-client-core:3.6.2")
                api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
                api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
                implementation("io.ktor:ktor-client-content-negotiation:3.6.2")
                implementation("io.ktor:ktor-client-encoding:3.6.2")
                implementation("io.ktor:ktor-serialization-kotlinx-json:3.6.2")
                implementation("com.github.MetrolistGroup.quackjs:quackjs:0.1.4")
            }
        }
        val desktopMain by getting {
            kotlin.srcDir(source.resolve("jvmCommonMain/kotlin"))
            kotlin.srcDir("src")
            dependencies { implementation("io.ktor:ktor-client-okhttp:3.6.2") }
        }
    }
}
tasks.register<Sync>("install") {
    dependsOn("desktopJar")
    into(layout.buildDirectory.dir("install"))
    from(tasks.named("desktopJar"))
    from(configurations.named("desktopRuntimeClasspath"))
}
