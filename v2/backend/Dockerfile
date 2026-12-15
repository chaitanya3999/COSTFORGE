FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install

COPY tsconfig.json ./
COPY sql ./sql
COPY src ./src

RUN npm run build

EXPOSE 8000

CMD ["sh", "-c", "npm run migrate && node dist/server.js"]
