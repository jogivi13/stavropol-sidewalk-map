"""Подготовить слои сайта из книги Excel и городской основы."""

import json
from pathlib import Path
from urllib.parse import urlsplit

import openpyxl
from pyproj import Transformer
from shapely import wkt
from shapely.geometry import mapping, shape
from shapely.ops import transform

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT.parent
OUT = ROOT / "public" / "data"
PROJECT = Transformer.from_crs(32637, 4326, always_xy=True).transform


def save(name, value):
    (OUT / f"{name}.json").write_text(
        json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )


def feature(geometry, **properties):
    return {"type": "Feature", "geometry": mapping(geometry), "properties": properties}


def collection(features):
    return {"type": "FeatureCollection", "features": list(features)}


def rows(sheet):
    for row in sheet.iter_rows(min_row=8):
        if row[1].value is not None:
            yield row


def sources(cells):
    links = []
    for cell in cells:
        url = cell.hyperlink.target if cell.hyperlink else None
        if url and urlsplit(url).scheme in {"http", "https"} and url not in links:
            links.append(url)
    return links


def observations(sheet, is_line):
    for row in rows(sheet):
        v = [cell.value for cell in row]
        if not v[-1]:
            raise ValueError(f"Нет геометрии у записи {v[1]}")
        details = slice(11, 13) if is_line else slice(12, 14)
        yield feature(
            transform(PROJECT, wkt.loads(v[-1])),
            id=v[1], title=v[2], condition=v[3], basis=v[4], date=str(v[5] or ""),
            length=v[6] if is_line else None,
            note=v[7 if is_line else 6],
            precision=v[8 if is_line else 7],
            links=sources(row[details]),
        )


def city_layer(filename, tolerance, road_types=None):
    data = json.loads((SOURCE / filename).read_text(encoding="utf-8"))
    for item in data["features"]:
        if not item["geometry"]:
            continue
        properties = item["properties"]
        kind = properties.get("highway")
        if road_types and kind not in road_types:
            continue
        geometry = shape(item["geometry"]).simplify(tolerance)
        if not geometry.is_empty:
            yield feature(geometry, kind=kind, name=properties.get("name"))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    book = openpyxl.load_workbook(SOURCE / "Stavropol_Map_Data.xlsx", data_only=True)
    save("observations", collection([
        *observations(book["Состояние — линии"], True),
        *observations(book["Состояние — точки"], False),
    ]))
    cells = []
    for row in rows(book["Ячейки 500 м"]):
        v = [cell.value for cell in row]
        cells.append(feature(
            transform(PROJECT, wkt.loads(v[21])),
            id=v[1], load=v[2], index=v[3], condition=v[4],
            priority=v[5], reason=v[6], priorityCode=v[13] or 0,
        ))
    save("cells", collection(cells))
    save("unmapped", [
        {"id": row[1].value, "title": row[2].value, "note": row[9].value,
         "precision": row[13].value, "links": sources(row[15:18])}
        for row in rows(book["Без координат"])
    ])
    save("attractions", collection(
        feature(transform(PROJECT, wkt.loads(row[8].value)),
                title=row[2].value, category=row[3].value, links=sources(row[6:7]))
        for row in rows(book["Места притяжения"])
    ))
    save("network", collection(
        feature(transform(PROJECT, wkt.loads(row[8].value)).simplify(0.000018))
        for row in rows(book["Сеть OSM"])
    ))
    roads = {"trunk", "primary", "secondary", "tertiary", "unclassified",
             "residential", "living_street"}
    save("base", {
        "boundary": collection(city_layer("границы.geojson", 0.000035)),
        "parks": collection(city_layer("зелень.geojson", 0.000045)),
        "water": collection(city_layer("водичка.geojson", 0.000035)),
        "roads": collection(city_layer("дороги.geojson", 0.000025, roads)),
        "rail": collection(city_layer("ждшка.geojson", 0.00003)),
    })


if __name__ == "__main__":
    main()
