# ClearTrace API 部署指南

## 概述

后端 API 服务，提供视频 URL 解析和去水印处理能力。

**仓库地址**：https://gitee.com/wuxian-society/clear-trace/tree/master/clear-trace-api

## 依赖

- Node.js >= 18.0.0
- FFmpeg（系统安装）

### FFmpeg 安装

**Windows**：
```bash
winget install ffmpeg
# 或从 https://ffmpeg.org/download.html 下载
```

**Linux (Ubuntu/Debian)**：
```bash
sudo apt install ffmpeg
```

**Railway/Render 部署**：
- Railway 自带 FFmpeg
- Render 需要在 Build Command 中安装

## 安装

```bash
cd clear-trace-api
npm install
```

## 本地运行

```bash
npm start
# 服务启动在 http://localhost:3000
```

## API 接口

### 健康检查
```
GET /api/health
```

### 解析视频 URL（获取直链）
```
POST /api/parse
Content-Type: application/json

{ "url": "https://v.douyin.com/xxxxx" }
```

### 处理视频
```
POST /api/process-url
Content-Type: application/json

{
  "url": "https://v.douyin.com/xxxxx",
  "mode": "blur",      // blur | crop | inpaint
  "position": "bottom-right"  // 水印位置
}
```

## 部署平台推荐

### 1. Railway（推荐，免费额度充足）

1. 注册 https://railway.app
2. New Project → Deploy from GitHub → 选择 `barberxu/clear-trace`
3. 设置 Root Directory 为 `clear-trace-api`
4. Railway 自动检测 Node.js，无需额外配置
5. Railway 自带 FFmpeg
6. 部署完成后获得的域名就是 API 地址

### 2. Render（免费，但冷启动慢）

1. 注册 https://render.com
2. New → Web Service
3. 连接到 GitHub 仓库
4. Root Directory: `clear-trace-api`
5. Build Command: `npm install`
6. Start Command: `npm start`
7. 注意：需要付费版才支持 FFmpeg，或用 Build Command 安装

### 3. 腾讯云函数 SCF（国内访问快）

1. 云函数控制台 → 新建函数
2. 选择 Express 框架
3. 上传代码包（含 node_modules）
4. 配置环境变量和触发器
5. 注意：需要额外配置 FFmpeg layer

## 小程序接入

获取 API 地址后，修改小程序 `watermark-eraser/pages/process/process.js`：

```javascript
// 替换 API 地址
const API_BASE = 'https://your-api.railway.app';  // 替换为实际地址

// 在 resolveVideoUrl 函数中调用 API
async function resolveVideoUrl(url, platform) {
  try {
    const res = await wx.request({
      url: `${API_BASE}/api/parse`,
      method: 'POST',
      data: { url },
      header: { 'Content-Type': 'application/json' }
    });
    
    if (res.data.success) {
      this.setData({ videoSrc: res.data.url, isResolving: false });
    } else {
      wx.showToast({ title: res.data.error, icon: 'none' });
    }
  } catch (err) {
    // 降级到模拟
    this.setData({ videoSrc: url, isResolving: false });
  }
}
```

## 注意事项

1. **微信服务器域名白名单**：需将 API 域名添加到小程序后台 → 开发管理 → 开发设置 → 服务器域名 → request 合法域名
2. **视频文件较大**：处理大视频可能超时，需配置较长的超时时间
3. **临时文件清理**：生产环境需要配置云存储（如腾讯云 COS）来存储处理结果
