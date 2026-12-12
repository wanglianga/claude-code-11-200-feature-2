# 构建阶段：安装依赖并产出静态发布版 dist/
FROM node:22-bookworm-slim AS build
WORKDIR /app

# 先拷贝依赖清单，充分利用 Docker 层缓存
COPY package.json package-lock.json ./
RUN npm ci --registry=https://registry.npmmirror.com

# 拷贝源码与星表，执行类型无关的 Vite 构建（esbuild 转译 TS/TSX）
COPY . .
RUN npm run build

# 发布阶段：nginx 托管同一套静态产物
FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80

HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]
