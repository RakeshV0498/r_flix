plugins {
    id("com.android.application")
}

val rflixUrl: String = (findProperty("rflixUrl") as String?)
    ?: System.getenv("RFLIX_URL")
    ?: ""
// Home-network address, tried first (e.g. http://192.168.1.50:8080). Blank = ask on the TV.
val rflixLocalUrl: String = (findProperty("rflixLocalUrl") as String?)
    ?: System.getenv("RFLIX_LOCAL_URL")
    ?: ""

android {
    namespace = "app.rflix.tv"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.rflix.tv"
        minSdk = 24
        targetSdk = 34
        versionCode = 4
        versionName = "1.3"
        buildConfigField("String", "RFLIX_URL", "\"${rflixUrl.trim().trimEnd('/')}\"")
        buildConfigField("String", "RFLIX_LOCAL_URL", "\"${rflixLocalUrl.trim().trimEnd('/')}\"")
    }

    buildFeatures { buildConfig = true }

    signingConfigs {
        // Sideloading only needs *a* signature. Use the standard debug key unless you
        // supply your own: -PrflixKeystore=/path -PrflixKeystorePassword=... -PrflixKeyAlias=...
        create("sideload") {
            val ks = findProperty("rflixKeystore") as String?
            if (ks != null) {
                storeFile = file(ks)
                storePassword = findProperty("rflixKeystorePassword") as String?
                keyAlias = findProperty("rflixKeyAlias") as String? ?: "rflix"
                keyPassword = findProperty("rflixKeystorePassword") as String?
            } else {
                initWith(getByName("debug"))
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("sideload")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Native player: Android's own media stack (hardware decoders, AC-3/E-AC-3/DTS passthrough, MKV, PGS subtitles)
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")
}
