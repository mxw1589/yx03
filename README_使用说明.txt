Cloudflare Worker：自动获取两个网站优选 IP，并套入 UUID/域名/WS 路径生成 VLESS 节点

默认来源：
1. ip.164746.xyz
   实际默认接口：https://ip.164746.xyz/ipTop10.html
2. https://vps789.com/cfip
   实际默认接口：https://vps789.com/public/sum/cfIpApi
   因为 /cfip 是网页，动态接口更适合 Worker 自动获取。

功能：
- 自动获取两个网站的最新 Cloudflare 优选 IP。
- 网页输入 UUID、域名/SNI/Host、WS 路径。
- 支持 1 到 3 套节点模板；你目前只有 2 套，填模板 1 和模板 2 即可，模板 3 留空会跳过。
- 自动生成 VLESS + WS + TLS 节点。
- 节点备注最后自动编号：节点A-001、节点A-002、节点B-011...
- 填写内容只保存在浏览器 localStorage，不会保存到服务器。

最简单部署方法：
1. 登录 Cloudflare。
2. 进入 Workers & Pages。
3. 创建 Worker。
4. 打开编辑代码。
5. 删除默认代码。
6. 打开本压缩包里的 worker.js，复制全部内容进去。
7. 保存并部署。
8. 打开 Worker 的网址。
9. 填入 UUID、域名、WS 路径，点击“获取 IP 并生成节点”。

Wrangler 命令部署：
1. npm install
2. npx wrangler login
3. npx wrangler deploy

vps789 分类说明：
- data.AllAvg：综合优选，默认推荐
- data.CT：电信
- data.CU：联通
- data.CM：移动

注意：
- 生成的是 VLESS + WS + TLS 格式。
- 如果你用的是 VMess，需要另外改格式。
- 如果某个来源接口临时无法访问，网页会显示错误，但另一个来源仍然可以继续生成。
- 如果节点不能用，通常需要检查：UUID、域名、WS 路径、SNI/Host、端口是否与服务端一致。
