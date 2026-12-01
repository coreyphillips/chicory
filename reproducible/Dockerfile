# The pinned environment Chicory's release APK is built in (#162), so anyone
# can build a release again from its tag and get the same bytes. IzzyOnDroid's
# rbtlog, for one, rebuilds each release and compares.
# scripts/build-reproducible-apk.sh builds this image and runs
# reproducible/build.sh in it.
#
# Linux x86_64 on purpose: Cargo's hashes for the Rust library depend on the
# host it is built on, and the macOS NDK differs from the Linux one, so a build
# on another host does not match (README, Rebuilding a release). The layout
# follows rbtlog's defaults: user build, home /build, source in /build/repo.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

ENV DEBIAN_FRONTEND=noninteractive
# The JDK runs the Gradle wrapper and sdkmanager. Gradle itself runs on the
# JDK that android/gradle/gradle-daemon-jvm.properties names. Autoconf,
# Automake, Libtool and Perl build Tor, Libevent and OpenSSL from source
# (scripts/build-tor-android.sh).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      autoconf automake build-essential ca-certificates curl git libtool \
      openjdk-17-jdk-headless perl pkg-config python3 unzip xz-utils \
 && rm -rf /var/lib/apt/lists/*

ARG NODE_VERSION=24.22.1
ARG NODE_SHA256=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
RUN curl -fsSLo /tmp/node.tar.xz \
      "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" \
 && echo "$NODE_SHA256  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /opt \
 && mv "/opt/node-v$NODE_VERSION-linux-x64" /opt/node \
 && rm /tmp/node.tar.xz
ENV PATH=/opt/node/bin:$PATH

# The SDK packages the build uses: android/build.gradle's platform, build tools
# and NDK, NDK 28.2 for react-native-nitro-tor (which builds with the Android
# Gradle Plugin's default NDK), and the CMake React Native libraries ask for.
ENV ANDROID_HOME=/opt/sdk
ARG CMDLINE_TOOLS=16111833
ARG CMDLINE_TOOLS_SHA256=0877a1d048fe4a24efe2eff536ca4223f7adeb58648bb81909d33c446918cfa8
RUN curl -fsSLo /tmp/tools.zip \
      "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS}_latest.zip" \
 && echo "$CMDLINE_TOOLS_SHA256  /tmp/tools.zip" | sha256sum -c - \
 && mkdir -p "$ANDROID_HOME/cmdline-tools" \
 && unzip -q /tmp/tools.zip -d "$ANDROID_HOME/cmdline-tools" \
 && mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest" \
 && rm /tmp/tools.zip \
 && yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses >/dev/null \
 && "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
      "platforms;android-37.0" "build-tools;37.0.0" \
      "ndk;27.1.12297006" "ndk;28.2.13676358" "cmake;3.22.1" >/dev/null

RUN useradd --create-home --home-dir /build --shell /bin/bash build \
 && chown -R build "$ANDROID_HOME"
USER build
WORKDIR /build
ENV HOME=/build CARGO_HOME=/build/.cargo RUSTUP_HOME=/build/.rustup \
    PATH=/build/.cargo/bin:$PATH

# Rust, at the version native/paykit-lookup/rust-toolchain.toml names, which
# scripts/build-reproducible-apk.sh passes in. A different one there is
# installed at build time instead.
ARG RUSTUP_VERSION=1.29.3
ARG RUSTUP_SHA256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
ARG RUST_TOOLCHAIN
RUN test -n "$RUST_TOOLCHAIN" \
 && curl -fsSLo /tmp/rustup-init \
      "https://static.rust-lang.org/rustup/archive/$RUSTUP_VERSION/x86_64-unknown-linux-gnu/rustup-init" \
 && echo "$RUSTUP_SHA256  /tmp/rustup-init" | sha256sum -c - \
 && chmod +x /tmp/rustup-init \
 && /tmp/rustup-init -y --no-modify-path --profile minimal \
      --default-toolchain "$RUST_TOOLCHAIN" \
      --target aarch64-linux-android --target armv7-linux-androideabi \
      --target x86_64-linux-android \
 && rm /tmp/rustup-init \
 && cargo install --locked cargo-ndk@3.5.4 \
 && rm -rf "$CARGO_HOME/registry" "$CARGO_HOME/git" \
 && mkdir -p "$CARGO_HOME/registry" /build/.gradle

# The app's Git dependencies are recorded with SSH URLs; they are public, and
# HTTPS needs no key.
RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"
