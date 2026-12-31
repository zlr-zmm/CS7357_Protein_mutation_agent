const worker = new Worker('/worker.js');
const response = new Promise((resolve, reject) => {
  worker.onmessage = ({ data }) => {
    worker.terminate();
    if (typeof data !== 'string' || data.length > 24 * 1024 ** 2) reject(Error('Python 结果过大'));
    else resolve(data);
  };
  worker.onerror = (event) => reject(Error(event.message || '计算环境加载失败'));
});
window.calculate = (job) => {
  worker.postMessage(job);
  return response;
};
