# syntax=docker/dockerfile:1
# 三场站箱号查询 —— 容器镜像
# 构建: docker build -t yard-query .
# 运行: docker run -p 8080:10000 --env-file .env yard-query

FROM node:22-alpine

WORKDIR /app

# 只装运行期依赖（mssql / tedious 都是纯 JS，不需要编译工具链）
COPY package.json package-lock.json* pnpm-lock.yaml* ./
RUN npm install --omit=dev --no-audit --no-fund

COPY . .

# 本机产物不进镜像
RUN rm -rf bin tools logs public-url.txt .git 2>/dev/null || true

# Render 会注入 PORT=10000；本地 docker run 用 -e PORT=10000 保持一致
ENV NODE_ENV=production \
    PORT=10000 \
    HOST=0.0.0.0

EXPOSE 10000

USER node

HEALTHCHECK --interval=30s --timeout=6s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||10000)+'/login').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
