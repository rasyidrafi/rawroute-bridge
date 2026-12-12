FROM oven/bun:1.4.2-slim
WORKDIR /app
COPY index.ts catalog.ts promotion.ts bynara.ts ./
COPY providers ./providers
RUN mkdir /socket && chown bun:bun /socket
USER bun
CMD ["bun", "index.ts"]
