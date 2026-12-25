three.js 0.188.0 (r188), MIT licence (see LICENSE), copied unchanged from the npm package `three`
(https://registry.npmjs.org/three/-/three-0.188.0.tgz, https://github.com/mrdoob/three.js).

What's here: the core (`build/three.module.js`, `build/three.core.js`) and, under `addons/` (the package's
`examples/jsm/`), OrbitControls, MapControls, TransformControls, GLTFLoader, BufferGeometryUtils and
SkeletonUtils. To add another addon, copy it from the same version into the same place.

A page that uses it needs this before its first module script:

```html
<script type="importmap">
  { "imports": { "three": "/vendor/three/three.module.js", "three/addons/": "/vendor/three/addons/" } }
</script>
```

and then:

```js
import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
```
