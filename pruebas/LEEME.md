# Pruebas con escenas sintéticas (verdad conocida)

    pip install opencv-python numpy
    python3 render.py seq 8            # 8 fotos + gt.json (poses reales, marcador de 30 cm)
    python3 render.py seq30 30 4.5     # 30 fotos en un recorrido de 9 m
    node run.js seq 26                 # ejecuta el pipeline de la app en Node (necesita ../vendor/opencv.js)
    python3 eval.py seq <índice foto inicial-1>   # error de la nube respecto a las superficies reales

Las rutas de los scripts apuntan a /home/user/...; ajústalas a tu carpeta.

Parcela circular (troncos repartidos, cámaras en un anillo mirando al centro):

    python3 render_plot.py p2 96 9          # 96 fotos en un anillo de 9 m de radio, 45 troncos de 16–40 cm
    node run_parcela.js p2                  # deja p2/res.json (cámaras y nube densa)
    python3 eval_parcela.py p2              # error de cámaras y, por tronco, puntos y error radial
    python3 render_plot.py p5 60 6 2        # 2 fotos por estación (horizontal y +30°, a medio paso)
    python3 eval_parcela_altura.py p5       # error de los troncos interiores por franja de altura

Posiciones de ARCore simuladas (escala y marco de la parcela) y LAS para inventario con el suelo limpio:

    node run_parcela_ar.js p5               # deja p5/ltm.las (suelo limpio) y p5/bruta.las, en metros con origen en el centro
