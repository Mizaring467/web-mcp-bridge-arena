"""
Prueba de integración REAL: puente WebSocket del fork -> Desktop Commander (STDIO).

Uso:
    python tests/test_desktop_commander_ws.py [--port 8101] [--dir C:\\ruta]

No modifica nada: solo ejecuta operaciones de lectura (get_config, list_directory, get_file_info).
"""

import argparse
import asyncio
import json
import sys

import websockets

PROTO = "2025-03-26"


async def rpc(ws, rid, method, params=None):
    await ws.send(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}))
    while True:
        msg = json.loads(await ws.recv())
        if msg.get("id") == rid:
            return msg


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8101)
    parser.add_argument("--dir", default=r"C:\Users\heidy\AI-Agent\web-mcp-bridge-arena")
    args = parser.parse_args()

    url = f"ws://127.0.0.1:{args.port}"
    print(f"[1] Conectando a {url} ...")
    async with websockets.connect(url, max_size=None, open_timeout=10) as ws:
        init = await rpc(ws, 1, "initialize", {
            "protocolVersion": PROTO, "capabilities": {},
            "clientInfo": {"name": "wmb-integration-test", "version": "1.0.0"},
        })
        info = (init.get("result") or {}).get("serverInfo") or {}
        print(f"[2] initialize OK -> server: {info.get('name')} {info.get('version')}")
        await ws.send(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}))

        tools = (await rpc(ws, 2, "tools/list")).get("result", {}).get("tools", [])
        names = [t["name"] for t in tools]
        print(f"[3] tools/list -> {len(names)} herramientas")
        for n in names:
            print(f"      - {n}")
        required = ["read_file", "read_multiple_files", "write_file", "list_directory", "start_search",
                    "get_more_search_results", "start_process", "read_process_output",
                    "interact_with_process", "list_processes", "get_config", "edit_block"]
        missing = [r for r in required if r not in names]
        print(f"    faltan esperadas: {missing or 'ninguna'}")

        cfg = (await rpc(ws, 3, "tools/call", {"name": "get_config", "arguments": {}})).get("result")
        text = "".join(c.get("text", "") for c in (cfg or {}).get("content", []))
        print(f"[4] get_config -> {len(text)} chars; isError={bool(cfg and cfg.get('isError'))}")
        if text:
            print("    " + text[:400].replace("\n", " "))

        listing = (await rpc(ws, 4, "tools/call", {
            "name": "list_directory", "arguments": {"path": args.dir},
        })).get("result")
        ltext = "".join(c.get("text", "") for c in (listing or {}).get("content", []))
        print(f"[5] list_directory({args.dir}) -> isError={bool(listing and listing.get('isError'))}")
        print("    " + ltext[:800].replace("\n", "\n    "))

        fi = (await rpc(ws, 5, "tools/call", {
            "name": "get_file_info", "arguments": {"path": args.dir + r"\manifest.json"},
        })).get("result")
        ftext = "".join(c.get("text", "") for c in (fi or {}).get("content", []))
        print(f"[6] get_file_info(manifest.json) -> isError={bool(fi and fi.get('isError'))}")
        print("    " + ftext[:300].replace("\n", " "))

        ok = len(tools) > 0 and not missing and not (cfg or {}).get("isError") and not (listing or {}).get("isError")
        print("[RESULTADO]", "VERIFICADO" if ok else "FALLIDO")
        sys.exit(0 if ok else 1)


if __name__ == "__main__":
    asyncio.run(main())
