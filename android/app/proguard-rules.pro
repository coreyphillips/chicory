# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# Called from native/paykit-lookup over JNI, by name.
-keep class org.rustls.platformverifier.** { *; }

# R8 shrinks but does not rename, so code found by name over JNI or through
# reflection keeps its name, and stack traces in Diagnostics stay readable.
-dontobfuscate

# JNA, which Iroh's uniffi bindings (computer.iroh) load the native library
# through, reads interface methods, callbacks and Structure fields by
# reflection.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class computer.iroh.** { *; }
-dontwarn java.awt.**
