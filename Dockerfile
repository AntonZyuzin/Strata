# syntax=docker/dockerfile:1

# Gexogon's server with its web client (11 §3.1): one program and the page's
# files in an image with nothing else in it — no shell, no other services.
#
#   docker compose up -d            builds it from these sources the first time
#
# Parts built elsewhere may be given instead of the stages of their names:
#   docker build --build-context program=<dir> --build-context page=<dir> .

# The program: static, SQLite inside. The target is named, though it is the
# image's own: so its flags are not for the macros the compiler loads.
FROM rust:1.97.0-alpine AS program-build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY spikes spikes
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=gexogon-program,target=/src/target \
    set -e; \
    here="$(rustc -vV | sed -n 's/^host: //p')"; \
    RUSTFLAGS="-C target-feature=+crt-static" \
      cargo build --release --locked --target "$here" -p strata-cli; \
    install -D "target/$here/release/strata" /out/strata

FROM scratch AS program
COPY --from=program-build /out/ /

# The cores for the browser: what `pnpm wasm` does, without wasm-pack. The
# stack's switch (`psm`) is in WASM's assembler, which is for clang.
FROM rust:1.97.0-alpine AS wasm-build
RUN apk add --no-cache clang llvm && rustup target add wasm32-unknown-unknown
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY .cargo .cargo
COPY crates crates
COPY spikes spikes
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=gexogon-wasm,target=/src/target \
    set -e; \
    version="$(sed -n '/^name = "wasm-bindgen"$/{n;s/version = "\(.*\)"/\1/p;}' Cargo.lock)"; \
    CARGO_TARGET_DIR=target/bindgen cargo install --locked --root /usr/local "wasm-bindgen-cli@$version"; \
    for part in backend:core layout:layout search:search; do \
      name="${part#*:}"; \
      cargo build --release --locked --target wasm32-unknown-unknown -p "strata-$name-wasm"; \
      wasm-bindgen --target web --out-name "strata_$name" --out-dir "/out/${part%:*}/pkg" \
        "target/wasm32-unknown-unknown/release/strata_${name}_wasm.wasm"; \
    done

# The page. Its files go out packed (`.gz` beside each), as the server takes them.
FROM node:22-alpine AS page-build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY crates/strata-desktop/package.json crates/strata-desktop/tauri.conf.json crates/strata-desktop/
COPY packages packages
RUN --mount=type=cache,id=gexogon-pnpm,target=/pnpm \
    pnpm install --frozen-lockfile --store-dir /pnpm --filter "@strata/ui..."
COPY --from=wasm-build /out/ packages/
RUN pnpm --filter @strata/ui build \
    && find packages/ui/dist -type f -size +1k \
      \( -name '*.js' -o -name '*.mjs' -o -name '*.css' -o -name '*.wasm' -o -name '*.json' -o -name '*.svg' -o -name '*.html' \) \
      -exec gzip -9 -k {} +

FROM scratch AS page
COPY --from=page-build /src/packages/ui/dist/ /

FROM alpine:3.23 AS folders
RUN mkdir -p /out/data /out/tmp

FROM scratch
COPY --from=program --chmod=755 /strata /usr/local/bin/strata
COPY --from=page / /usr/share/gexogon
# Nobody of the host: a folder of the host mounted here is to be theirs (`chown 65532`).
COPY --from=folders --chown=65532:65532 /out/data /var/lib/strata
COPY --from=folders --chown=65532:65532 /out/tmp /tmp
USER 65532:65532
WORKDIR /var/lib/strata
ENV STRATA_LISTEN=0.0.0.0:8080 STRATA_DATA=/var/lib/strata STRATA_WEB=/usr/share/gexogon
EXPOSE 8080
VOLUME /var/lib/strata
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD ["strata", "health"]
ENTRYPOINT ["strata"]
CMD ["serve"]
