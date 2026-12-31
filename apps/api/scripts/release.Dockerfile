# Build from the repository root. Only the allowlisted source files enter this image.
FROM node:24-trixie-slim AS engine
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl libtesseract-dev libleptonica-dev cmake g++ make && \
    curl -fsSL https://codeload.github.com/tesseract-ocr/tesseract/tar.gz/refs/tags/5.5.6 -o /tmp/tess.tar.gz && \
    echo "0344a7f4dee60cb59aa3898537db71e704657e7ed5d1ab3d4abf21f15c8a6cdd  /tmp/tess.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/tess.tar.gz -C /tmp && \
    cmake -S /tmp/tesseract-5.5.6 -B /tmp/build -DBUILD_TRAINING_TOOLS=OFF -DCMAKE_BUILD_TYPE=Release && \
    cmake --build /tmp/build -j4 && cmake --install /tmp/build

FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-noto-core fonts-liberation libtesseract-dev libleptonica-dev ca-certificates
COPY --from=engine /usr/local/bin/tesseract /usr/bin/tesseract
COPY --from=engine /usr/local/lib/libtesseract* /usr/local/lib/
RUN ldconfig && /usr/bin/tesseract --version
WORKDIR /project
RUN npm install --ignore-scripts --no-audit --no-fund @vercel/nft@1.3.0 picomatch@4.0.4
COPY api/ api/
COPY vercel.json .
WORKDIR /project/apps/api
COPY apps/api/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/api/src/ src/
COPY apps/api/drizzle/ drizzle/
COPY apps/api/public-precedent/ public-precedent/
COPY apps/api/tests/ tests/
COPY apps/api/scripts/ scripts/
COPY apps/api/tsconfig.json .
RUN npm run build
ENV E5_ASSETS_DIR=/project/apps/api/.e5-assets
CMD ["sleep","7200"]
