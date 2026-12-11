# Reproducible toolbox image: Node + Chromium for headless rendering.
#   docker build -t bpmn-workbench .
#   docker run --rm -v "$PWD/processes:/work/processes" -v "$PWD/.bpmn-out:/work/.bpmn-out" bpmn-workbench verify
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-dejavu-core fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_DOWNLOAD=1 \
    BPMN_CHROME=/usr/bin/chromium

WORKDIR /work
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

ENTRYPOINT ["npm", "run", "--silent"]
CMD ["verify"]
