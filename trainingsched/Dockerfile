# The app is the same image that runs in Docker; this only adds what Home Assistant asks of an app image.
# Raise the tag together with `version` in config.yaml.
FROM ghcr.io/kjori/trainingsched:2.3.0

# The labels the Home Assistant docs ask for when an image is not built by their GitHub builder.
# BUILD_VERSION and BUILD_ARCH are supplied by the Supervisor.
ARG BUILD_VERSION=dev
ARG BUILD_ARCH=amd64
LABEL io.hass.version="${BUILD_VERSION}" \
      io.hass.type="app" \
      io.hass.arch="${BUILD_ARCH}"

# The Supervisor mounts /data owned by root.
USER root
