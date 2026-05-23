/**
 * ClearTrace API Server
 * 视频去水印后端服务
 * 
 * Endpoints:
 * POST /api/parse      - 解析视频URL，返回直链
 * POST /api/process    - 处理视频，去除水印
 * GET  /api/health     - 健康检查
 */

const express = require('express');
const cors = require('cors');
const axios = require('axios');
const cheerio = require('cheerio');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');

const execAsync = promisify(exec);

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(os.tmpdir(), 'clear-trace-uploads');
const OUTPUT_DIR = path.join(os.tmpdir(), 'clear-trace-output');

// 确保上传和输出目录存在
[UPLOAD_DIR, OUTPUT_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// 生成唯一ID
function genId() {
  return crypto.randomBytes(8).toString('hex');
}

// ====== 工具函数 ======

// 下载文件到临时路径
async function downloadFile(url, filepath) {
  const response = await axios({
    method: 'GET',
    url,
    responseType: 'stream',
    timeout: 60000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      'Referer': 'https://www.google.com/',
    }
  });
  
  const writer = fs.createWriteStream(filepath);
  response.data.pipe(writer);
  
  return new Promise((resolve, reject) => {
    writer.on('finish', resolve);
    writer.on('error', reject);
  });
}

// ====== 视频平台解析 ======

// 抖音解析
async function parseDouyin(url) {
  try {
    // 短链接重定向获取真实URL
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
      },
      maxRedirects: 5,
      timeout: 15000,
    });
    
    const html = response.data;
    const $ = cheerio.load(html);
    
    // 从HTML中提取视频直链
    const patterns = [
      /playAddr:["']([^"']+)["']/,
      /src:["']([^"']+\.mp4[^"']*)["']/,
      /"playApi":"([^"]+)"/,
      /https?:\/\/[^\s"']+\.mp4[^\s"']*/,
    ];
    
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match) {
        let videoUrl = match[1];
        // 如果是相对路径，补全域名
        if (videoUrl.startsWith('//')) {
          videoUrl = 'https:' + videoUrl;
        }
        // 替换域名以获取无水印版本
        videoUrl = videoUrl.replace(/v\d+-dot\.gifshow/, 'aweme-ccdot');
        return { success: true, url: videoUrl, platform: 'douyin' };
      }
    }
    
    // 尝试从RENDER_DATA中提取
    const renderMatch = html.match(/"video_url":\s*"([^"]+)"/);
    if (renderMatch) {
      return { success: true, url: decodeURIComponent(renderMatch[1]), platform: 'douyin' };
    }
    
    return { success: false, error: '无法解析抖音视频链接' };
  } catch (err) {
    console.error('抖音解析失败:', err.message);
    return { success: false, error: '抖音解析失败: ' + err.message };
  }
}

// 快手解析
async function parseKuaishou(url) {
  try {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
      },
      maxRedirects: 5,
      timeout: 15000,
    });
    
    const html = response.data;
    
    // 快手视频URL提取
    const patterns = [
      /"src":\s*"([^"]+\.mp4[^"]*)"/,
      /"playUrl":\s*"([^"]+)"/,
      /https?:\/\/[^\s"']+kuaishou[^\s"']*\.mp4[^\s"']*/,
    ];
    
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match) {
        let videoUrl = match[1];
        if (videoUrl.startsWith('//')) videoUrl = 'https:' + videoUrl;
        return { success: true, url: videoUrl, platform: 'kuaishou' };
      }
    }
    
    return { success: false, error: '无法解析快手视频链接' };
  } catch (err) {
    console.error('快手解析失败:', err.message);
    return { success: false, error: '快手解析失败: ' + err.message };
  }
}

// B站解析
async function parseBilibili(url) {
  try {
    // 提取BV号
    const bvMatch = url.match(/BV[\w]+/);
    const aidMatch = url.match(/av(\d+)/);
    
    if (!bvMatch && !aidMatch) {
      return { success: false, error: '无法识别B站视频ID' };
    }
    
    const bvid = bvMatch ? bvMatch[0] : null;
    const aid = aidMatch ? aidMatch[1] : null;
    
    // 使用B站API获取视频信息
    const apiUrl = bvid 
      ? `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`
      : `https://api.bilibili.com/x/web-interface/view?aid=${aid}`;
    
    const resp = await axios.get(apiUrl, { timeout: 10000 });
    const data = resp.data;
    
    if (data.code !== 0 || !data.data) {
      return { success: false, error: 'B站视频不存在或无法访问' };
    }
    
    const videoData = data.data;
    const pages = videoData.pages;
    const cid = pages && pages[0] ? pages[0].cid : videoData.cid;
    
    // 获取视频下载链接（需要登录态，这里尝试获取公开链接）
    const playUrl = `https://api.bilibili.com/x/playurl?bvid=${bvid}&cid=${cid}&qn=80&fnval=0&fnval=8&fourk=1`;
    const playResp = await axios.get(playUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 10000,
    });
    
    if (playResp.data.code === 0 && playResp.data.data && playResp.data.data.durl) {
      const durl = playResp.data.data.durl[0];
      return { success: true, url: durl.url, platform: 'bilibili', title: videoData.title };
    }
    
    return { success: false, error: 'B站视频需要较高权限才能获取下载链接' };
  } catch (err) {
    console.error('B站解析失败:', err.message);
    return { success: false, error: 'B站解析失败: ' + err.message };
  }
}

// 小红书解析
async function parseXiaohongshu(url) {
  try {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
      },
      timeout: 15000,
    });
    
    const html = response.data;
    const $ = cheerio.load(html);
    
    // 提取视频URL
    const patterns = [
      /"stream":\s*\{[^}]*"h265":"([^"]+)"/,
      /"stream":\s*\{[^}]*"hd":"([^"]+)"/,
      /https?:\/\/[^\s"']+xiaohongshu[^\s"']*\.mp4[^\s"']*/,
    ];
    
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match) {
        let videoUrl = match[1];
        if (videoUrl.startsWith('//')) videoUrl = 'https:' + videoUrl;
        return { success: true, url: videoUrl, platform: 'xiaohongshu' };
      }
    }
    
    return { success: false, error: '无法解析小红书视频链接' };
  } catch (err) {
    console.error('小红书解析失败:', err.message);
    return { success: false, error: '小红书解析失败: ' + err.message };
  }
}

// 微博解析
async function parseWeibo(url) {
  try {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
      },
      timeout: 15000,
    });
    
    const html = response.data;
    const $ = cheerio.load(html);
    
    // 微博视频URL提取
    const patterns = [
      /"mp4_720p_mp4":\s*"([^"]+)"/,
      /"mp4_hd_url":\s*"([^"]+)"/,
      /"mp4_sd_url":\s*"([^"]+)"/,
      /https?:\/\/[^\s"']+weibo[^\s"']*\.mp4[^\s"']*/,
    ];
    
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match) {
        let videoUrl = decodeURIComponent(match[1]);
        if (videoUrl.startsWith('//')) videoUrl = 'https:' + videoUrl;
        return { success: true, url: videoUrl, platform: 'weibo' };
      }
    }
    
    return { success: false, error: '无法解析微博视频链接' };
  } catch (err) {
    console.error('微博解析失败:', err.message);
    return { success: false, error: '微博解析失败: ' + err.message };
  }
}

// 根据URL检测平台并解析
async function parseVideoUrl(originalUrl) {
  const lower = originalUrl.toLowerCase();
  
  if (lower.includes('douyin.com') || lower.includes('iesdouyin.com') || lower.includes('v.douyin.com')) {
    return parseDouyin(originalUrl);
  } else if (lower.includes('kuaishou.com') || lower.includes('v.kuaishou.com') || lower.includes('gifshow.com')) {
    return parseKuaishou(originalUrl);
  } else if (lower.includes('bilibili.com') || lower.includes('b23.tv')) {
    return parseBilibili(originalUrl);
  } else if (lower.includes('xiaohongshu.com') || lower.includes('xhslink.com')) {
    return parseXiaohongshu(originalUrl);
  } else if (lower.includes('weibo.com') || lower.includes('weibo.cn')) {
    return parseWeibo(originalUrl);
  } else if (/\.mp4|\.m3u8|\.mov|\.avi/i.test(originalUrl)) {
    return { success: true, url: originalUrl, platform: 'direct' };
  }
  
  return { success: false, error: '不支持的视频平台' };
}

// ====== 视频处理 ======

// FFmpeg 模糊去水印
async function processVideoBlur(inputPath, outputPath, options = {}) {
  const { x = 0.7, y = 0.85, w = 0.28, h = 0.12, blur = 20 } = options;
  
  // 获取视频尺寸
  const { stdout: probeOut } = await execAsync(
    `ffprobe -v quiet -print_format json -show_streams "${inputPath}"`
  );
  const probe = JSON.parse(probeOut);
  const videoStream = probe.streams.find(s => s.codec_type === 'video');
  
  if (!videoStream) throw new Error('无法读取视频流');
  
  const vw = videoStream.width;
  const vh = videoStream.height;
  
  // 计算裁剪区域（像素坐标）
  const cropX = Math.round(x * vw);
  const cropY = Math.round(y * vh);
  const cropW = Math.round(w * vw);
  const cropH = Math.round(Math.min(h * vh, vh - cropY));
  
  // 使用FFmpeg boxblur滤镜
  const filter = `[0:v]boxblur=${blur}:${blur}:force_at_enabled=1[blurred];` +
    `[blurred]drawbox=x=${cropX}:y=${cropY}:w=${cropW}:h=${cropH}:color=black@t=1[out]`;
  
  await execAsync(
    `ffmpeg -i "${inputPath}" -filter_complex "${filter}" -map "[out]" -map 0:a -c:v libx264 -c:a copy -y "${outputPath}"`,
    { timeout: 300000 }
  );
  
  return outputPath;
}

// FFmpeg 裁剪去水印
async function processVideoCrop(inputPath, outputPath, options = {}) {
  const { x = 0.7, y = 0.85, w = 0.28, h = 0.12 } = options;
  
  const { stdout: probeOut } = await execAsync(
    `ffprobe -v quiet -print_format json -show_streams "${inputPath}"`
  );
  const probe = JSON.parse(probeOut);
  const videoStream = probe.streams.find(s => s.codec_type === 'video');
  const vw = videoStream.width;
  const vh = videoStream.height;
  
  const cropX = Math.round(x * vw);
  const cropY = Math.round(y * vh);
  const cropW = Math.round(w * vw);
  const cropH = Math.round(Math.min(h * vh, vh - cropY));
  
  // 裁剪并填充边缘
  const newW = vw;
  const newH = vh - cropH;
  
  const filter = `crop=${vw}:${newH}:0:0,scale=${vw}:${vh}:force_original_aspect_ratio=decrease,` +
    `pad=${vw}:${vh}:(ow-iw)/2:(oh-ih)/2:black`;
  
  await execAsync(
    `ffmpeg -i "${inputPath}" -vf "${filter}" -c:v libx264 -c:a copy -y "${outputPath}"`,
    { timeout: 300000 }
  );
  
  return outputPath;
}

// FFmpeg 智能填充去水印（使用周边像素填充）
async function processVideoInpaint(inputPath, outputPath, options = {}) {
  const { x = 0.7, y = 0.85, w = 0.28, h = 0.12 } = options;
  
  const { stdout: probeOut } = await execAsync(
    `ffprobe -v quiet -print_format json -show_streams "${inputPath}"`
  );
  const probe = JSON.parse(probeOut);
  const videoStream = probe.streams.find(s => s.codec_type === 'video');
  const vw = videoStream.width;
  const vh = videoStream.height;
  
  const cropX = Math.round(x * vw);
  const cropY = Math.round(y * vh);
  const cropW = Math.round(w * vw);
  const cropH = Math.round(Math.min(h * vh, vh - cropY));
  
  // 使用delogo滤镜 + 模糊
  const filter = `delogo=x=${cropX}:y=${cropY}:w=${cropW}:h=${cropH}:show=0,` +
    `boxblur=10:10`;
  
  await execAsync(
    `ffmpeg -i "${inputPath}" -vf "${filter}" -c:v libx264 -c:a copy -y "${outputPath}"`,
    { timeout: 300000 }
  );
  
  return outputPath;
}

// 处理视频主函数
async function processVideo(inputPath, outputPath, params = {}) {
  const { mode = 'blur', position = 'bottom-right' } = params;
  
  // 水印位置预设
  const POSITION_MAP = {
    'bottom-right':    { x: 0.70, y: 0.85, w: 0.28, h: 0.12 },
    'bottom-left':     { x: 0.02, y: 0.85, w: 0.28, h: 0.12 },
    'top-left':        { x: 0.02, y: 0.02, w: 0.28, h: 0.12 },
    'top-right':       { x: 0.70, y: 0.02, w: 0.28, h: 0.12 },
    'bottom-center':   { x: 0.30, y: 0.88, w: 0.40, h: 0.10 },
    'bottom-full':     { x: 0.00, y: 0.88, w: 1.00, h: 0.12 },
    'top-right-small': { x: 0.85, y: 0.02, w: 0.13, h: 0.08 },
  };
  
  const pos = POSITION_MAP[position] || POSITION_MAP['bottom-right'];
  
  switch (mode) {
    case 'blur':
      return processVideoBlur(inputPath, outputPath, pos);
    case 'crop':
      return processVideoCrop(inputPath, outputPath, pos);
    case 'inpaint':
      return processVideoInpaint(inputPath, outputPath, pos);
    default:
      return processVideoBlur(inputPath, outputPath, pos);
  }
}

// ====== API 路由 ======

// 健康检查
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'ClearTrace API',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// 解析视频URL
app.post('/api/parse', async (req, res) => {
  try {
    const { url } = req.body;
    
    if (!url) {
      return res.status(400).json({ success: false, error: '缺少url参数' });
    }
    
    console.log('解析URL:', url);
    const result = await parseVideoUrl(url);
    
    res.json(result);
  } catch (err) {
    console.error('解析失败:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 处理视频（URL模式）
app.post('/api/process-url', async (req, res) => {
  try {
    const { url, mode = 'blur', position = 'bottom-right' } = req.body;
    
    if (!url) {
      return res.status(400).json({ success: false, error: '缺少url参数' });
    }
    
    console.log('处理视频URL:', url);
    
    // 第一步：解析获取直链
    const parseResult = await parseVideoUrl(url);
    if (!parseResult.success) {
      return res.status(400).json(parseResult);
    }
    
    // 第二步：下载视频
    const jobId = genId();
    const inputPath = path.join(UPLOAD_DIR, `${jobId}_input.mp4`);
    const outputPath = path.join(OUTPUT_DIR, `${jobId}_output.mp4`);
    
    console.log('下载视频到:', inputPath);
    await downloadFile(parseResult.url, inputPath);
    
    // 第三步：处理视频
    console.log('开始处理视频，模式:', mode, '位置:', position);
    await processVideo(inputPath, outputPath, { mode, position });
    
    // 第四步：返回处理结果
    // 注意：生产环境应该上传到云存储并返回URL
    // 这里返回文件路径（仅用于本地测试）
    res.json({
      success: true,
      jobId,
      mode,
      position,
      message: '处理完成',
      // outputUrl: 需要配置云存储后返回实际URL
    });
    
    // 清理临时文件（异步）
    setTimeout(() => {
      try {
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      } catch (e) { /* ignore */ }
    }, 300000);
    
  } catch (err) {
    console.error('处理失败:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 获取处理结果
app.get('/api/result/:jobId', (req, res) => {
  const { jobId } = req.params;
  const outputPath = path.join(OUTPUT_DIR, `${jobId}_output.mp4`);
  
  if (fs.existsSync(outputPath)) {
    res.json({ success: true, ready: true, jobId });
  } else {
    res.json({ success: true, ready: false, jobId });
  }
});

// 下载处理结果
app.get('/api/download/:jobId', (req, res) => {
  const { jobId } = req.params;
  const outputPath = path.join(OUTPUT_DIR, `${jobId}_output.mp4`);
  
  if (!fs.existsSync(outputPath)) {
    return res.status(404).json({ success: false, error: '文件不存在或已过期' });
  }
  
  res.download(outputPath);
});

// 启动服务器
app.listen(PORT, () => {
  console.log(`ClearTrace API 服务已启动，端口: ${PORT}`);
  console.log(`上传目录: ${UPLOAD_DIR}`);
  console.log(`输出目录: ${OUTPUT_DIR}`);
});
