import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Local check only (no Android SDK here): compiles app/src/main/kotlin against an android.jar
// so mistakes show up before CI builds the real APK.
//   ./gradlew -PjvmOnly=true -PappCheck=true -PandroidJar=/path/to/android.jar :appcheck:compileKotlin
plugins {
    id("org.jetbrains.kotlin.jvm")
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

val coroutinesVersion: String by project

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    sourceSets["main"].kotlin.srcDirs(rootProject.file("app/src/main/kotlin"), file("src/stub/kotlin"))
}

dependencies {
    implementation(project(":server"))
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:$coroutinesVersion")
    compileOnly(files(providers.gradleProperty("androidJar").get()))
}
