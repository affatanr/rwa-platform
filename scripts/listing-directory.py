"""Build the server-side reference from locally downloaded Nasdaq Trader directories."""
import csv
import datetime
import json
import pathlib
import re

directory = pathlib.Path(".local/audit")
rows = {}
dates = set()
for source in ("nasdaqlisted", "otherlisted"):
    lines = (directory / (source + ".txt")).read_text().splitlines()
    stamp = re.fullmatch(r"File Creation Time: (\d{8})\d{2}:\d{2}\|+", lines[-1])
    if not stamp:
        raise ValueError("Directory timestamp missing")
    dates.add(datetime.datetime.strptime(stamp[1], "%m%d%Y").date().isoformat())
    for row in csv.DictReader(lines[:-1], delimiter="|"):
        name = row["Security Name"].strip()
        if row["Test Issue"] != "N" or row["ETF"] != "N" or row.get("Financial Status", "N") != "N":
            continue
        if not re.search(r"\b(common stock|common shares|ordinary shares|capital stock)\b", name, re.I):
            continue
        if re.search(r"\b(warrants?|units?|preferred|depositary|depository|rights?|notes?|fund|ETF|debentures?)\b", name, re.I):
            continue
        symbol = row.get("Symbol") or row["ACT Symbol"]
        rows[symbol] = [name, row.get("Exchange", "NASDAQ")]
if len(dates) != 1 or len(rows) < 1000:
    raise ValueError("Incomplete or inconsistent directories")
pathlib.Path("src/worker/listed-equities.json").write_text(json.dumps({"asOf":dates.pop(),"equities":dict(sorted(rows.items()))},indent=1)+"\n")
