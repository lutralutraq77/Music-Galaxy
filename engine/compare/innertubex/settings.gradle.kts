rootProject.name = "with-innertubex"
dependencyResolutionManagement {
    repositories {
        mavenCentral()
        maven("https://jitpack.io") { content { includeGroup("com.github.MetrolistGroup.quackjs") } }
    }
}
