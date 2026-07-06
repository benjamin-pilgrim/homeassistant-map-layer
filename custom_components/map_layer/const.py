"""Constants for the Map Layer integration."""

DOMAIN = "map_layer"

KIND_XYZ_TILE = "xyz_tile"
PROJECTION_WEB_MERCATOR = "EPSG:3857"
TILE_SCHEME_XYZ = "xyz"

DEFAULT_TOKEN_TTL_SECONDS = 300
MAX_TOKEN_TTL_SECONDS = 300

EVENT_REGISTRY_UPDATED = f"{DOMAIN}_registry_updated"
