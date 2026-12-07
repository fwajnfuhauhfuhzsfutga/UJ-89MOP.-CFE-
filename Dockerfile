FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data && chmod 777 /app/data

ENV PORT=7860
EXPOSE 7860

CMD ["node", "src/index.js"]
