import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("org.jetbrains.kotlin.jvm")
    application
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

val sqliteJdbcVersion: String by project

dependencies {
    implementation(project(":server"))
    runtimeOnly("org.xerial:sqlite-jdbc:$sqliteJdbcVersion:natives-all")
    runtimeOnly("org.slf4j:slf4j-simple:2.0.17")
    // WebP photo uploads on the PC runner (Android decodes WebP itself)
    implementation("com.twelvemonkeys.imageio:imageio-webp:3.12.0")
    testImplementation(kotlin("test"))
    testImplementation("org.xerial:sqlite-jdbc:$sqliteJdbcVersion:natives-all")
}

application {
    mainClass.set("com.ironicxsoft.qrmenu.jvm.MainKt")
    applicationName = "qrmenu-host"
}

tasks.test {
    useJUnitPlatform()
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
