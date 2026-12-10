FROM node:20-alpine
WORKDIR /srv/web
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# 生产镜像：先构建并原子切换发布版本，再由零依赖静态服务器托管当前发布，
# 旧发布脚本随 releases 清理整体下架，入口固定文件名保证旧书签刷新可用。
RUN npm run publish:release
ENV HOST=0.0.0.0 PORT=5173
EXPOSE 5173
CMD ["npm", "run", "serve:release"]
