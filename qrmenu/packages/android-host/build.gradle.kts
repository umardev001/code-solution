buildscript {
    repositories {
        mavenCentral()
        google()
    }
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:${property("kotlinVersion")}")
        // the Android Gradle plugin comes from Google's Maven; skip it for JVM-only builds
        if (findProperty("jvmOnly") != "true") classpath("com.android.tools.build:gradle:${property("agpVersion")}")
    }
}
