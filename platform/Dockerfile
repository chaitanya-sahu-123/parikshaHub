FROM node:22-alpine
WORKDIR /app
COPY platform/package*.json ./
RUN npm install
COPY platform/tsconfig.json ./
COPY platform/src ./src
COPY platform/migrations ./migrations
RUN npm run build
CMD ["node", "dist/apps/application-service.js"]
