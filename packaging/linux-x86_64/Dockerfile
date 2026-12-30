FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive \
    CARGO_HOME=/opt/cargo \
    RUSTUP_HOME=/opt/rustup \
    PATH=/opt/cargo/bin:${PATH}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        curl \
        file \
        git \
        libayatana-appindicator3-dev \
        libfuse2 \
        libgirepository1.0-dev \
        libgtk-3-dev \
        libssl-dev \
        libsoup-3.0-dev \
        libwebkit2gtk-4.1-dev \
        libxdo-dev \
        librsvg2-dev \
        patchelf \
        pkg-config \
        python3 \
        python3-pip \
        wget \
    && rm -rf /var/lib/apt/lists/*

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain stable \
    && cargo install tauri-cli --locked --version 2.11.2 \
    && chmod -R a+rwX /opt/cargo /opt/rustup

RUN apt-get update \
    && apt-get install -y --no-install-recommends xdg-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
