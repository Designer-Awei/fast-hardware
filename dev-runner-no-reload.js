/**
 * 无热重载开发运行脚本
 * 专门用于测试覆盖功能，避免重启问题
 */

const { spawn } = require('child_process');
/** 直接解析项目本地 electron 可执行文件路径，避免经过 cmd/npx 多层套娃透传 SW_HIDE */
const electronBinary = require('electron');

console.log('🚀 启动Electron应用（无热重载模式）...');
console.log('💡 此模式下不会因为文件变化而重启应用');
console.log('💡 适合测试元件覆盖功能');
console.log('⏹️  按 Ctrl+C 停止应用\n');

const electronProcess = spawn(electronBinary, ['.'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'development' },
  shell: false,
  windowsHide: false,
  detached: false
});

console.log(`📋 Electron进程ID: ${electronProcess.pid}`);

electronProcess.on('close', (code) => {
  console.log(`🔚 Electron进程关闭，代码: ${code}`);
  process.exit(code);
});

electronProcess.on('error', (error) => {
  console.error('❌ Electron启动失败:', error);
  process.exit(1);
});

// 处理进程退出信号
process.on('SIGINT', () => {
  console.log('\n👋 正在关闭应用...');

  if (electronProcess) {
    console.log('🔪 终止Electron进程...');

    if (process.platform === 'win32') {
      try {
        spawn('taskkill', ['/pid', electronProcess.pid, '/t', '/f'], {
          stdio: 'ignore'
        });
      } catch (error) {
        console.warn('⚠️  taskkill失败，使用普通kill');
        electronProcess.kill('SIGKILL');
      }
    } else {
      electronProcess.kill('SIGTERM');
    }
  }

  console.log('✅ 应用已关闭');
  process.exit(0);
});

process.on('SIGTERM', () => {
  if (electronProcess) {
    electronProcess.kill('SIGKILL');
  }
  process.exit(0);
});
