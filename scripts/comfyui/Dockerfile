# A clean ComfyUI to record fixtures from: a pinned release, CPU only, no
# models, no custom nodes and no user data, so nothing personal can reach a
# recording. `scripts/fixtures/main.ts` builds and runs it with compose.yaml.
# Base images by digest as well as tag: a rebuilt tag would change what
# system_stats reports, and the recording with it.
ARG PYTHON_IMAGE=python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.13.10@sha256:a3ea1357342c1a4bf9a0c53a3deb1b55379aefa037338d8113d5771efa01774f

FROM ${UV_IMAGE} AS uv

FROM ${PYTHON_IMAGE}
ARG COMFYUI_VERSION=0.48.0
ARG COMFYUI_COMMIT=96489a738aa2b10cf8505d63348543d5d9e0595a
ARG TORCH_VERSION=2.15.0
ARG TORCHVISION_VERSION=0.29.2
ARG TORCHAUDIO_VERSION=2.11.1
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_NO_CACHE=1 \
    UV_SYSTEM_PYTHON=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

# The tag, checked against the commit it named when this file was written.
RUN git clone --depth 1 --branch "v${COMFYUI_VERSION}" https://github.com/comfyanonymous/ComfyUI /comfyui \
 && test "$(git -C /comfyui rev-parse HEAD)" = "${COMFYUI_COMMIT}" \
 && rm -rf /comfyui/.git

WORKDIR /comfyui
# CPU wheels first, pinned, so requirements.txt finds torch satisfied instead
# of pulling the CUDA build.
RUN uv pip install "torch==${TORCH_VERSION}" "torchvision==${TORCHVISION_VERSION}" "torchaudio==${TORCHAUDIO_VERSION}" \
      --index-url https://download.pytorch.org/whl/cpu \
 && uv pip install -r requirements.txt

# What ComfyUI ships in its input folder (example.png), copied into the
# running one at start.
RUN useradd --uid 10001 comfy \
 && mv /comfyui/input /comfyui/input.dist
USER comfy

# Everything ComfyUI writes (user data, inputs, outputs, temp files, torch's
# caches) goes under /run/comfyui and /tmp, which compose.yaml mounts as
# tmpfs: a recording leaves nothing on the Docker host's disk, and runs even
# when that disk is full.
ENV HOME=/tmp
EXPOSE 8188
HEALTHCHECK --interval=2s --timeout=2s --start-period=120s --retries=60 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8188/api/system_stats', timeout=2)"
CMD ["sh", "-c", "mkdir -p /run/comfyui/user && cp -R /comfyui/input.dist /run/comfyui/input && exec python main.py --cpu --listen 0.0.0.0 --port 8188 --user-directory /run/comfyui/user --input-directory /run/comfyui/input --output-directory /run/comfyui/output --temp-directory /run/comfyui"]
