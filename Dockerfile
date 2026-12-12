FROM oven/bun:1.4.2-slim
WORKDIR /app
COPY tokenrouter.ts longcat.ts meta.ts opendesign.ts openrouter.ts tokenharbor.ts kenari.ts sources.ts index.ts catalog.ts promotion.ts bynara.ts ./
COPY account ./account
COPY providers ./providers
RUN mkdir /socket && chown bun:bun /socket
USER bun
CMD ["bun", "index.ts"]
