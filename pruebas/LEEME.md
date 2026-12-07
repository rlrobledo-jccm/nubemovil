# Pruebas con escenas sintéticas (verdad conocida)

    pip install opencv-python numpy
    python3 render.py seq 8            # 8 fotos + gt.json (poses reales, marcador de 30 cm)
    python3 render.py seq30 30 4.5     # 30 fotos en un recorrido de 9 m
    node run.js seq 26                 # ejecuta el pipeline de la app en Node (necesita ../vendor/opencv.js)
    python3 eval.py seq <índice foto inicial-1>   # error de la nube respecto a las superficies reales

Las rutas de los scripts apuntan a /home/user/...; ajústalas a tu carpeta.
