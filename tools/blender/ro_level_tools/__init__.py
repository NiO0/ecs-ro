"""RO Level Tools: Blender as the game's level editor.

Model the scenery as usual (1 m = 1 cell; floor_* walkable, col_* blocking: PLAN.md §6.1), then
place the gameplay on it from the 3D view's sidebar (N > RO Level): the player spawn, monster
spawners, NPCs (shown as their sprites), warps, lamps and walk-in interiors. Export writes the
level's `.glb` and `.level.ron` into the game's `assets/levels/<id>/`; Play starts the game there
(at the 3D cursor), and a running game rebuilds the level every time it's exported again
(saving the .blend exports too). Open Level brings an existing level in, comments and all.

Models of your own become pieces of Studio's Map Builder: New Piece and Send to Map Builder (`pieces.py`).
"""



def _modules():
    # Imported here so the plain-Python parts (ron, level_io, catalog) load without Blender.
    from . import ops, overlay, pieces, props, ui

    return (props, ops, pieces, ui, overlay)


def register():
    for module in _modules():
        module.register()


def unregister():
    for module in reversed(_modules()):
        module.unregister()
