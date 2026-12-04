plugins {
    id("com.android.application")
}

val rflixUrl: String = (findProperty("rflixUrl") as String?)
    ?: System.getenv("RFLIX_URL")
    ?: ""

android {
    namespace = "app.rflix.tv"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.rflix.tv"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "RFLIX_URL", "\"${rflixUrl.trim().trimEnd('/')}\"")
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
