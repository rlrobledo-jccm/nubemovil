# NubeMóvil

Web app instalable (PWA) que **captura una secuencia de fotos con solape y genera una nube de puntos 3D en el propio móvil**. No se usa ningún servidor: las fotos, el cálculo y la nube se quedan en el teléfono. Funciona en Android (Chrome) y en iPhone (Safari 16.4 o posterior).

## Qué hace

1. **Captura guiada.** En la pantalla de cámara se ve la foto anterior en semitransparente y, encima, su contorno proyectado sobre lo que ves ahora. Una barra indica el % de solape con la foto anterior, calculado en tiempo real emparejando puntos característicos:
   - **verde** entre 60 % y 85 %, y además te has desplazado;
   - **ámbar** si el solape es justo o si apenas te has movido;
   - **rojo** si el solape es insuficiente.

   Con cada foto se guarda el solape medido y la gravedad del acelerómetro. Las miniaturas del levantamiento muestran ese solape con un color.
2. **Importar fotos** de la galería. Se lee la focal del EXIF.
3. **Generar nube.** Todo el cálculo ocurre en el móvil, en segundo plano:
   - Puntos característicos ORB (OpenCV en WebAssembly) y emparejamiento con las 4 fotos siguientes. Con «recorrido cerrado», también se empareja el final con el principio.
   - Matriz esencial con RANSAC, pose inicial, registro incremental con PnP y triangulación.
   - **Ajuste de haces** (Levenberg–Marquardt con complemento de Schur). Reajusta poses, puntos y la **focal**, así que la cámara queda autocalibrada. Es local durante el registro y global en hitos y al final, para que escale a cientos de fotos.
   - **Nube densa**:
     1. Para cada foto se elige una vecina con una relación base/profundidad de aproximadamente 0,1.
     2. Las dos fotos se rectifican y se calcula la disparidad con SGM (census 5×5, 4 caminos, comprobación izquierda-derecha y filtro de motas).
     3. Los mapas de disparidad se reproyectan en 3D y se fusionan por vóxeles. Se exige que cada punto aparezca en al menos 2 pares.
   - **Escala:** si hay marcadores ArUco impresos de lado conocido, se detectan en todas las fotos, se triangulan sus esquinas y se fija la escala en metros.
   - **Vertical:** la nube se exporta con Z hacia arriba, según la gravedad medida al disparar. En fotos importadas se usa la vertical media de las cámaras.
4. **Visor 3D** (táctil): tamaño de punto, posiciones de cámara y **escala manual con dos puntos**. Tocas dos puntos de la nube y escribes la distancia real entre ellos.
5. **Exportar** en **PLY** binario (doble precisión, RGB) y en **LAS 1.2** (formato de punto 2, RGB, resolución de 0,1 mm), listos para CloudCompare, QGIS, LAStools, etc. El origen es la primera foto, Z apunta arriba y las unidades son metros si hay escala. En la app Android con ARCore (modo parcela) la escala sale de las posiciones de ARCore y el origen es el centro marcado junto al jalón. El botón **🌲 LAS inventario** exporta además con el suelo limpio para programas que sacan el MDT del punto más bajo (LTM); ver «Exportar para LTM».

## Cómo capturar para que la nube salga con poca distorsión

- **Desplázate, no gires.** Entre foto y foto, da 1 o 2 pasos de lado o alrededor del objeto. Girar sobre ti mismo no da profundidad.
- **Mantén un solape del 60 al 85 %**, con la barra en verde.
- **Usa siempre la misma orientación** (todas en vertical o todas en horizontal) y **no hagas zoom**.
- **Escala:** imprime marcadores en `markers.html` y mide el lado negro con una regla. Colócalos planos y rígidos, de forma que cada uno se vea en varias fotos. Con varios marcadores repartidos, la escala es más robusta. Al procesar, indica el lado en cm.
- **Recorridos largos** (por ejemplo, una parcela): camina de forma continua y saca una foto cada 1 o 2 pasos. Si cierras la vuelta, termina viendo lo mismo que al principio y marca «recorrido cerrado».
- **Evita** superficies lisas sin textura, reflejos y elementos que se muevan (ramas con viento, personas).
- Si alguna foto no conecta con el resto, la app la descarta y lo indica en el registro del procesado.

## Calidad y tiempos

Pruebas con escenas sintéticas de verdad conocida (incluidas en `pruebas/`), en Chrome de escritorio:

| Secuencia | Fotos registradas | Error de reproyección | Error de escala | Focal autocalibrada | Error de la nube densa (mediana / p90) | Tiempo |
|---|---|---|---|---|---|---|
| 8 fotos, escena a unos 8 m | 8/8 | 0,64 px | < 0,5 % | 764,7 px (real: 768) | 2,3 cm / 7 cm | 33 s |
| 30 fotos, recorrido de 9 m | 30/30 | 0,67 px | 0,3 % (cámaras a ±5 mm) | 769,2 px (real: 768) | 3,0 cm / 8,6 cm | 147 s |

En un móvil de gama media, cuenta con entre 2 y 4 veces más tiempo que en esas pruebas. Calidad «Rápida» sirve para una vista previa y «Alta» aumenta la resolución de la nube densa. Mantén la app abierta y la pantalla encendida mientras calcula: se pide el bloqueo de pantalla automáticamente cuando el navegador lo permite.

## Instalar en el móvil

La cámara del navegador **solo funciona con HTTPS**, así que hay que alojar esta carpeta en una web estática. No necesita servidor de cálculo. Opciones gratuitas:

- **Netlify Drop:** entra en https://app.netlify.com/drop y arrastra la carpeta `nubemovil`. En unos segundos te da una URL https.
- **GitHub Pages:** sube la carpeta a un repositorio y activa Pages.
- **Cloudflare Pages**, **Vercel** o cualquier hosting estático.

Después, abre la URL en el móvil y usa «Añadir a pantalla de inicio». La primera vez se descarga el motor (unos 14 MB) y a partir de ahí **funciona sin conexión**, también en el campo.

Para probar en local desde un PC: `python3 -m http.server 8000` dentro de la carpeta y abre `http://localhost:8000`. La importación y el procesado funcionan; la cámara del móvil necesita HTTPS.

## Estructura

```
index.html, css/, js/app.js     interfaz (captura, procesado, visor three.js)
js/worker.js                    cálculo en segundo plano (OpenCV.js + pipeline)
js/sfm.js                       rasgos, emparejamiento, SfM incremental y ajuste de haces
js/geometry.js, js/linalg.js    geometría de dos vistas, triangulación y álgebra lineal
js/dense.js                     rectificación, SGM y fusión
js/pipeline.js                  orquestación, marcadores, exportación PLY/LAS
markers.html                    hoja imprimible de marcadores ArUco 4×4
sw.js, manifest.webmanifest     modo sin conexión e instalación
vendor/                         OpenCV.js 5.0 y three.js r170
```

## Limitaciones conocidas

- La precisión depende de la captura. Con fotos de 1280 px, la nube densa se calcula a 640 px en calidad normal y a 960 px en calidad alta.
- El cierre de bucle solo empareja el principio con el final del recorrido. Si pasas varias veces por el mismo sitio en momentos distintos, la deriva acumulada no se corrige del todo.
- Las fotos se toman del vídeo de la cámara (hasta 1920×1440), no del sensor completo. Así todas las fotos tienen la misma geometría, y la focal se autocalibra.

## Si la nube sale como una línea o un abanico

Casi siempre significa que las fotos se hicieron **girando el móvil desde el mismo sitio**. Sin desplazamiento no hay paralaje y no se puede medir profundidad. La app ahora lo detecta:

- **En la captura:** compara el giro del móvil (giroscopio) con el cambio de imagen. Si has girado en vez de desplazarte, te avisa en ámbar.
- **Al procesar:**
  - El registro muestra el paralaje de cada par de fotos. Las fotos sin desplazamiento aparecen marcadas con ⚠️.
  - Si todo el recorrido es demasiado corto respecto a la distancia a la escena, el proceso se detiene y explica el motivo.

**Cómo hacerlo bien:** camina 1 o 2 pasos entre foto y foto, de lado o alrededor del objeto, apuntando siempre a lo que quieres levantar. Por ejemplo, para un árbol a 5 m, separa cada foto entre 0,5 y 1 m de la anterior.

## Escanear un objeto dando la vuelta

- Deja el objeto en el centro de la imagen, mantén la misma distancia y avanza unos **10° por foto** (unas 36 por vuelta). A 3 m del tronco son unos 50 cm: **menos de un paso**. Si das pasos grandes, el objeto cambia demasiado, solo coincide el fondo y la app te pedirá que retrocedas.
- La barra de la cámara mide la **zona común** con la foto anterior y el **ángulo de paralaje** (cuánto ha cambiado el punto de vista). En verde, dispara. En ámbar con «demasiado», retrocede un poco.
- Marca «recorrido cerrado» al procesar para unir la última foto con la primera.
- En la prueba sintética (36 fotos alrededor de un tronco a 2,5 m), se situaron 36/36 cámaras con un error de ±1 cm. Con pasos de 15° la conexión ya falla en algunas zonas.

## Luz y contraste

- La app aplica **realce de contraste local (CLAHE)** antes de buscar puntos y de calcular la profundidad, para recuperar textura en zonas muy iluminadas y en sombras. En una prueba con media imagen casi quemada se pasó de 11 a 17 fotos enlazadas, y de 1.300 a 4.600 puntos.
- **Exposición automática** (Android/Chrome): si hay zonas quemadas, la app baja sola la compensación de exposición (hasta −2 EV). Si la imagen queda oscura y sin quemados, la vuelve a subir. El botón «☀ auto» pasa a manual si prefieres fijarla tú. Sin control de exposición (iPhone), se muestra el aviso «zonas quemadas».
- En iPhone, la web no puede controlar la exposición. Otra opción es hacer las fotos con la cámara nativa del móvil (con HDR) y usar «Importar fotos», aunque así se pierde la guía de solape en vivo.
- Lo ideal es un cielo cubierto o tener el sol a la espalda, evitando el contraluz. Lo que sale blanco puro no tiene textura y no se puede reconstruir.

## Disparo automático

Pulsa **A** en la pantalla de cámara. Haz tú la primera foto y después **camina y detente**. La app detecta que estás parado comparando los fotogramas del vídeo, con tolerancia al temblor de la mano, y comprueba con el giroscopio que no estás girando. Cuando llevas unos 0,35 s parado, la imagen está nítida y la zona común y el paso con la foto anterior son válidos, dispara sola. Debajo se ve qué falta: «solape ✓/✗ · paso ✓/✗ · quieto ✓/✗».

- **Paso corto / normal / largo:** fija el ángulo objetivo entre fotos (más o menos 2°, 3° y 4,5° de paralaje medido), para que la separación sea constante.
- Si te pasas del paso o la zona común baja del 62 % sin que te hayas parado, el móvil vibra tres veces y muestra «¡para un momento!».
- Si estás quieto pero aún no te has desplazado lo suficiente, no dispara.
- Si el navegador no da acceso a los sensores (por ejemplo, porque se ha denegado el permiso en iPhone), dispara al alcanzar el paso elegido.

## Disparo por intervalos y ráfaga por estación (botón ⏱)

- **Continuo:** el disparador arranca y para una foto cada 0,5 / 1 / 1,5 / 2 / 3 / 5 s, para ir caminando o con el móvil en una pértiga. Dispara en el instante más quieto de una ventana de 0,6 s (menos trepidación). Pitido agudo = foto; pitido grave + vibración = esa foto no solapa con la anterior (camina más despacio o baja el intervalo). En modo parcela no dispara hasta haber avanzado medio paso en la vuelta y avisa si vas demasiado rápido.
- **Ráfaga por estación:** un toque en cada estación hace 3, 5 o 7 fotos. Entre foto y foto hay que **desplazar** el móvil (pasos laterales de ~30 cm, subir la pértiga un tramo o en cruz): girar desde el mismo sitio no da paralaje. Cada foto se dispara sola al notar movimiento y luego quietud (sensores de movimiento o paralaje medido en vivo); en pértiga, que nunca está quieta del todo, dispara a los 2,5 s si el giro es pequeño. Un toque durante la espera dispara ya. En modo parcela solo la primera foto de la ráfaga cuenta como estación.
- **🔒 Fijar foco y exposición:** congela foco, exposición y balance de blancos en los valores actuales (constraints de Image Capture; Chrome Android y la WebView del APK; en iPhone no).
- **Resolución completa:** `ImageCapture.takePhoto()` (sensor entero) en vez del fotograma de vídeo; focal de Camera2 en el APK o aprendida aparte para estas fotos. Ocupa 4–6 MB por foto y la app reduce a 1.280–1.600 px al procesar: la ganancia es sobre todo para exportar a otros programas. No mezclar con fotos de vídeo en el mismo levantamiento. Con ARCore (parcela en el APK) no aplica: las fotos son las de ARCore.

## Levantamientos grandes (cientos de fotos)

- Simulación de 333 fotos en una parcela (pruebas/render_plot.py): antes el cálculo necesitaba más de 3 GB (la nube densa crecía sin límite) y en el móvil el sistema cerraba la app. Desde v21: pistas multivista y ajuste de haces con arrays planos, mapas de profundidad compactados por vóxel antes de fusionar y como mucho 150 mapas repartidos por el recorrido. Mismo resultado en las pruebas (cámaras idénticas, nube densa con los mismos puntos).
- Con más de 120 fotos, «Generar nube» ofrece usar 1 de cada 2 o 3 fotos (por defecto 1 de cada 2 a partir de 250). Con disparo por intervalos las fotos vecinas son casi iguales y basta.
- El registro del cálculo se guarda cada pocos segundos: si el sistema cierra la app, al volver a abrir el levantamiento se avisa del último paso. Las fotos están en la base de datos de la app y no se pierden.
- **Calcular en el PC:** «📤 Exportar fotos» en el móvil (en partes de ≤200 MB guardadas en Descargas/NubeMovil) y, en el PC, la misma web en Chrome con «📦 Importar levantamiento (.zip)» (inicio), eligiendo todas las partes a la vez. Se recuperan el orden, los metadatos de cada foto (giro, GPS, ARCore) y los ajustes de la parcela (`metadatos.json`). Sin metadatos, ordena por nombre con orden numérico.
- Tiempo orientativo: en un PC, 333 fotos ≈ 10 min de emparejado + 6 min de ajuste + 8 min de nube densa; en el móvil, varias veces más.

## Georreferenciación (GPS)

- Al capturar, la app guarda la posición GPS de cada foto. En la pantalla de cámara se muestra «GPS ±x m». En las fotos importadas, el GPS se lee del EXIF.
- Al abrir la nube, si hay al menos 3 fotos con GPS, la app ajusta la nube a **UTM ETRS89** (EPSG:258xx; en España normalmente 25829, 25830 o 25831). El ajuste incluye el giro en planta, la traslación y la altitud. La escala se toma de los marcadores (o de los 2 puntos) si la hay; si no, se toma del GPS.
- El visor muestra la precisión estimada de la posición, del rumbo y de la escala si sale del GPS. El botón 🌍 UTM / 📐 local elige en qué coordenadas exportar.
- El **LAS lleva el EPSG incrustado** (GeoKeyDirectory), así que QGIS y CloudCompare lo sitúan directamente.
- **Precisión esperable** con el GPS de un móvil (3–5 m): la posición de la nube queda en torno a ±1 m. El rumbo y la escala dependen del tamaño del recorrido. Alrededor de un árbol no sirven; usa marcadores para la escala. En una parcela de 30–50 m, el rumbo queda a unos pocos grados.
- Prueba simulada: 30 fotos en un recorrido de 9 m con un ruido GPS de 3 m. Las cámaras quedaron a ±0,8 m de su posición real. La escala por GPS tuvo un error del 41 % (la app estimó ±38 %). Por eso, en recorridos cortos, la escala debe venir de los marcadores.

## Monte abierto (parcelas forestales)

En monte abierto casi todo es hierba, copas y cielo, que dan pocos puntos fiables; lo que engancha las fotos son los troncos. Si entre dos fotos el paso o el giro es grande, no queda zona común y la nube se corta en tramos.

- Pasos cortos (1 paso) y giros pequeños (menos de 10° por foto). Mejor modo automático con paso «corto».
- Si el indicador está en rojo («Sin zona común»), no dispares: vuelve atrás hasta que se ponga verde. La app pide un segundo toque para disparar una foto sin solape, porque esa foto quedaría suelta.
- Mantén varios troncos cercanos en el encuadre y apunta algo hacia abajo (menos cielo).
- Al procesar, el registro indica los tramos que no conectan y entre qué fotos se pierde la conexión. Solo se usa el tramo mayor para no mezclar zonas desplazadas.

Detalles técnicos: la verificación de pares usa el solver mínimo de 5 puntos (`js/fivept.js`) con RANSAC y refinamiento no lineal, que conecta pares con pocas coincidencias que el 8 puntos descartaba. Si dos fotos consecutivas están verificadas pero no comparten puntos ya triangulados, se encadenan suponiendo un paso como el de las fotos vecinas.

## Focal de la cámara (se aprende sola)

Las fotos de la cámara de la app salen del vídeo, que no tiene la misma focal que las fotos de la cámara nativa (el móvil recorta y estabiliza el vídeo), así que una foto nativa no sirve para calibrar. La app guarda la focal que estima el ajuste de haces en cada levantamiento que sale bien y la usa como valor inicial en los siguientes. Si escribes una focal en las opciones de un levantamiento, esa manda.

## Parcela circular: alcance y guía de tomas

### Hasta qué distancia salen puntos

El límite lo pone la nube densa, que se calcula a 640 px (calidad normal) o 960 px (alta). Con la focal típica de un móvil (26 mm eq.) eso es una focal de unos 480 px o 720 px. Un tronco sale bien mientras ocupa al menos unos 8 píxeles de ancho en esa imagen:

| Diámetro del tronco | Normal (640 px) | Alta (960 px) |
|---|---|---|
| 10 cm | 6 m | 9 m |
| 15 cm | 9 m | 13 m |
| 20 cm | 12 m | 18 m |
| 30 cm | 18 m | 27 m |

La distancia que cuenta es la de **la cámara más cercana que ve el tronco**, no la de todas. El error en profundidad crece con el cuadrado de la distancia (σZ ≈ Z²·σd / (f·B)), así que pasado ese límite el tronco aparece con pocos puntos y deformado. La app pone en la vista densa cada foto con una vecina separada en torno al 10 % de la distancia mediana a la escena.

Prueba sintética (`pruebas/render_plot.py`): 96 fotos en un anillo de 9 m mirando al centro (0,6 m entre fotos) y 45 troncos de 16 a 40 cm, en calidad normal:

- 96/96 cámaras situadas, con 3,5 cm de error.
- Troncos dentro del anillo, vistos a 2–9 m: entre 3.000 y 90.000 puntos cada uno, con 2 a 4 cm de error en la superficie.
- Troncos pegados a las cámaras (menos de 2 m): unos cientos de puntos y 7–9 cm de error.
- Troncos fuera del anillo, vistos solo desde el otro lado (19–23 m): 10–70 puntos y 8–20 cm de error. En la práctica, se pierden.
- Con 48 fotos (1,2 m entre fotos) la secuencia no enlazaba bien y la reconstrucción salió deformada. Entre troncos, el paso tiene que ser corto.

En campo real (corteza menos texturada, viento, oclusiones y luz) hay que contar con algo menos que en la prueba.

### Modo parcela circular

En la pantalla de inicio pulsa **🎯 Nueva parcela de campo**: se crea un levantamiento nuevo, se abre la configuración de la parcela y, al pulsar «Activar en la cámara», se abre la cámara con la guía. En un levantamiento ya creado también puedes pulsar **🎯 Parcela circular**. En la configuración escribes el radio de la parcela, el diámetro mínimo de tronco que te interesa y la calidad con la que vas a procesar. La app calcula:

- **Vueltas concéntricas, todas mirando al centro.** La primera va a R + 2 m, por fuera del borde, porque los troncos a menos de 2 m de la cámara salen mal. Si el centro queda más lejos que la profundidad útil, se añaden vueltas interiores.
- **Fotos por vuelta y paso.** Como máximo hay 0,6 m y 8° entre fotos, con un mínimo de 45 fotos por vuelta.

Ejemplos en calidad normal: con una parcela de 8 m y troncos de 20 cm sale una vuelta a 10 m con 105 fotos. Con 10 m y troncos de 15 cm salen dos vueltas, a 12 m (126 fotos) y a 5,5 m (58 fotos).

**Altura: una o dos fotos por estación.** Con el móvil en vertical (26 mm eq.), el campo vertical es de unos 67°. Una foto horizontal hecha a 1,5 m de altura cubre los troncos hasta unos 3,5 m de altura a 3 m de distancia, 5 m a 5 m y 8 m a 10 m (algo menos si inclinas hacia abajo para ver el suelo). Para el diámetro normal (1,30 m) basta una foto. Para el fuste alto o la copa, elige «2 fotos en cada estación»: las fotos se alternan: una horizontal, medio paso más allá otra inclinada unos 30° hacia arriba, y así sucesivamente. No se hacen las dos desde el mismo sitio, porque dos fotos sin desplazamiento no tienen paralaje y en la prueba desestabilizaban la reconstrucción. La guía mide la inclinación con el sensor del móvil y te avisa cuando está bien. Las dos fotos se solapan en un 40 % aproximadamente, y así se enlazan en la misma secuencia. Esto es mejor que una segunda vuelta entera inclinada, que la app no podría enlazar con la primera. A cambio, salen el doble de fotos y el cálculo tarda el doble.

Prueba sintética con 60 estaciones en un anillo de 6 m y troncos de hasta 11,6 m de altura:

| Captura | Cámaras | Troncos con puntos por altura (0–2 / 4–6 / 6–8 / 8–10 / 10–12 m) | Error |
|---|---|---|---|
| 1 foto horizontal | 60/60, 4,4 cm | 10 / 10 / 7 / 0 / 0 de 10 | 6–8 cm |
| 2 fotos desde el mismo sitio | 120/120, pero la vuelta se deforma (1,1 m) | — | inservible |
| 2 fotos alternas a medio paso (la que hace la app) | 120/120, 3,3 cm | 10 / 10 / 10 / 10 / 10 de 10 | 3–4 cm |

### Distancia al centro con un marcador en el jalón

El móvil no sabe a qué distancia estás del centro: el GPS tiene un error de 3 a 5 m (más bajo arbolado) y contar pasos con la brújula acumula un error de 1 a 2 m en una vuelta. La forma fiable es **poner un marcador ArUco en el jalón central** (`markers.html`, por ejemplo de 20 cm de lado en un A4, a la altura del pecho). Para que se vea desde toda la vuelta, pon 3 o 4 marcadores alrededor del jalón, o usa una caja con un marcador en cada cara. Escribe el lado del marcador en la configuración de la parcela.

En la cámara, la app busca el marcador en el centro de la imagen a resolución completa dos veces por segundo y calcula la distancia como focal × lado / tamaño en píxeles. Usa el lado vertical del marcador, que no se acorta al verlo de lado. Debajo de la guía de avance aparece «Centro a 11,6 m (vuelta a 12,0 m): aléjate 0,4 m». El disparo automático no dispara si estás fuera de ±max(0,4 m, 4 %) del radio de la vuelta.

En la prueba sintética, con un marcador de 20 cm, el error fue del 1 al 3 % hasta 12 m (también visto a 50° de lado), y del 4 % a 15 m. Más lejos el marcador ocupa menos de 18 px y deja de detectarse; para vueltas mayores usa un marcador más grande. La primera vez, ponte a una distancia medida con cinta y pulsa «📏 Calibrar distancia»: así se corrige la focal real del vídeo de tu móvil, y el ajuste se guarda.

**En la cámara:**

- Aparece una línea vertical discontinua: mantén el **jalón del centro** sobre ella en todas las fotos.
- Un mapa muestra la parcela, las vueltas, las fotos hechas y dónde estás.
- Debajo del mapa se indica cuánto te falta para la siguiente foto.

**Cómo funciona la guía.** Si miras siempre al centro, lo que gira el móvil entre dos fotos es justo el ángulo que has avanzado sobre el círculo. El giroscopio lo mide con precisión de 1° o menos, y el paso es radio × ángulo. Por eso la guía **no usa el GPS**: con un error de 3 a 5 m es más grande que el paso entre fotos. Tampoco usa la brújula, que se desvía cerca de metales.

**Qué es fiable y qué no:**

- **El avance entre fotos y el cierre de la vuelta son fiables.** El giro acumulado deriva poco, unos pocos grados por vuelta.
- **La distancia al centro no la puede medir el móvil.** Lleva una cinta o una cuerda del radio de la vuelta atada al jalón central, o marca antes el círculo con unos jalones.

**Durante la toma:**

- Con el disparo automático (A) activado, la foto se hace sola cuando has avanzado el ángulo justo y estás quieto.
- Si vas en sentido contrario o te pasas, el aviso se pone en rojo.
- Al completar la vuelta, la app lo indica. Si hay más vueltas, pulsa «Pasar a la vuelta siguiente», camina hacia el centro haciendo una foto por paso corto y pulsa «Empezar vuelta N» al llegar al nuevo radio.
- Al procesar, marca «recorrido cerrado».

**Limitación:** el cierre de bucle solo empareja la última foto con la primera. Empieza todas las vueltas en el mismo rumbo (por ejemplo, desde el sur del centro), así la última foto de la vuelta interior mira en la misma dirección que la primera foto del levantamiento.

## Exportar para LTM (inventario con nube de puntos)

LTM lee LAS/PLY con X, Y, Z en metros y Z arriba, y saca el modelo del terreno del **punto más bajo de cada celda de 0,5 m**. Con la fotogrametría del móvil el suelo trae unos ±3 cm de ruido, así que ese mínimo queda 5–10 cm por debajo del suelo real. **🌲 LAS inventario** ajusta un plano local (celdas de 25 cm) a la franja del suelo, quita los puntos que quedan por debajo y lleva al plano los que están dentro del ruido. Troncos y matorral no se tocan. En la parcela simulada (pruebas/run_parcela_ar.js) el error del MDT de LTM baja de −10 cm a −1 cm dentro de la parcela.

Exige la nube en metros: marcador, ARCore, 📏 o UTM por GPS.

Límite conocido: el contorno de los troncos tiene unos 5 cm de dispersión (error de las poses de unos 3 cm y ruido de profundidad), y LTM solo acepta un círculo con un error medio de 8 mm (o el 12 % del radio). Con sus umbrales por defecto detecta pocos troncos; con tolerancias de 3–4 cm los detecta todos dentro de la parcela.
