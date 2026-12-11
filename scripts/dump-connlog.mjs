// Prints the client's connection log (bambao.connlog) from every Bambao page over the WebView2 debug port.
// Start the client with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222" set first, then run this when stuck.
const port = process.argv[2] ?? "9222";
let pages;
try {
	pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((p) => p.type === "page");
} catch (e) {
	console.error(`Nothing listens on ${port}: the client was not started with the debug port, or it has exited.`, e.cause?.code ?? e.message);
	process.exit(1);
}
for (const [n, p] of pages.entries()) {
	const ws = new WebSocket(p.webSocketDebuggerUrl);
	await new Promise((r) => (ws.onopen = r));
	const expression = "JSON.stringify({href: location.href, log: window.__bambaoConnLog ? JSON.parse(window.__bambaoConnLog()) : JSON.parse(localStorage.getItem('bambao.connlog') ?? '[]')})";
	const result = await new Promise((resolve) => {
		ws.onmessage = (e) => resolve(JSON.parse(e.data).result?.result?.value);
		ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
	});
	ws.close();
	const { href, log } = JSON.parse(result ?? '{"href":"","log":[]}');
	console.log(`--- page ${n}: ${href} (${log.length} entries)`);
	for (const x of log.slice(-120)) console.log(x.t, x.label, x.event, x.data ? JSON.stringify(x.data) : "");
}
process.exit(0);
