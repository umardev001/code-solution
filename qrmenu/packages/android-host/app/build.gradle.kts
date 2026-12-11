import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.zip.ZipFile

// IronicXsoft QR Menu - Version A host app (spec Section 8): the :server module inside a
// foreground service, the built web UI in the APK assets, Bluetooth ESC/POS printing.
//   Debug APK (signed with the fixed key in app/debug.keystore):  ./gradlew :app:assembleDebug
// Needs packages/web/dist (npm run build -w @qrmenu/web in qrmenu/) and the Android SDK.

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val sqliteJdbcVersion: String by project
val coroutinesVersion: String by project
val appVersionName: String by project
val appVersionCode: String by project

val webDist = rootProject.file("../web/dist")
val fontsDir = rootProject.file("../server-node/assets/fonts")
val generatedAssets = layout.buildDirectory.dir("generated/qrmenu/assets")
val generatedJni = layout.buildDirectory.dir("generated/qrmenu/jniLibs")

android {
    namespace = "com.ironicxsoft.qrmenu.host"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.ironicxsoft.qrmenu.host"
        minSdk = 28
        targetSdk = 35
        versionCode = appVersionCode.toInt()
        versionName = appVersionName
    }

    // A fixed debug key (committed on purpose, it protects nothing): every debug APK, from any PC
    // or from GitHub Actions, has the same signature, so a new APK installs over the old one.
    signingConfigs {
        getByName("debug") {
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }
    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("debug")
        }
        getByName("release") {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }
    buildFeatures { buildConfig = true }

    sourceSets {
        getByName("main") {
            assets.srcDir(generatedAssets)
            jniLibs.srcDir(generatedJni)
        }
    }

    packaging {
        resources {
            excludes += setOf(
                "META-INF/INDEX.LIST", "META-INF/DEPENDENCIES", "META-INF/LICENSE*", "META-INF/NOTICE*",
                "META-INF/*.version", "META-INF/native-image/**", "META-INF/versions/9/previous-compilation-data.bin",
                "META-INF/io.netty.versions.properties", "org/sqlite/native/**",
            )
            pickFirsts += setOf("META-INF/versions/9/module-info.class", "module-info.class")
        }
    }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation(project(":server"))
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:$coroutinesVersion")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
}

// ---------------- generated inputs ----------------

/** the web UI (packages/web/dist) and the slip fonts go into the APK assets */
val copyQrmenuAssets by tasks.registering(Sync::class) {
    description = "Copies packages/web/dist and the slip fonts into the app assets"
    doFirst {
        if (!File(webDist, "index.html").isFile) {
            throw GradleException("packages/web/dist is missing. Build it first: cd qrmenu && npm ci && npm run build -w @qrmenu/shared && npm run build -w @qrmenu/web")
        }
    }
    from(webDist) { into("web") }
    from(fontsDir) {
        include("Poppins-Regular.ttf", "Poppins-Bold.ttf", "NotoNastaliqUrdu-Variable.ttf")
        into("fonts")
    }
    into(generatedAssets)
}

/** SQLite for Android: libsqlitejdbc.so for each ABI, from the sqlite-jdbc natives-android jar */
val sqliteNatives: Configuration by configurations.creating { isTransitive = false }
dependencies { sqliteNatives("org.xerial:sqlite-jdbc:$sqliteJdbcVersion:natives-android") }

val extractSqliteNatives by tasks.registering {
    description = "Puts libsqlitejdbc.so for every Android ABI into jniLibs"
    val jars = sqliteNatives
    val out = generatedJni
    inputs.files(jars)
    outputs.dir(out)
    doLast {
        val abis = mapOf("aarch64" to "arm64-v8a", "arm" to "armeabi-v7a", "x86" to "x86", "x86_64" to "x86_64")
        val dest = out.get().asFile
        dest.deleteRecursively()
        var count = 0
        for (jar in jars.files) {
            ZipFile(jar).use { zip ->
                for (entry in zip.entries()) {
                    val m = Regex("^org/sqlite/native/Linux-Android/([^/]+)/libsqlitejdbc\\.so$").matchEntire(entry.name) ?: continue
                    val abi = abis[m.groupValues[1]] ?: continue
                    val f = File(dest, "$abi/libsqlitejdbc.so")
                    f.parentFile.mkdirs()
                    zip.getInputStream(entry).use { input -> f.outputStream().use { input.copyTo(it) } }
                    count++
                }
            }
        }
        if (count < 4) throw GradleException("sqlite-jdbc natives-android: found $count of 4 ABIs")
    }
}

tasks.named("preBuild") { dependsOn(copyQrmenuAssets, extractSqliteNatives) }
