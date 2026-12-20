FROM python:3.13-slim

WORKDIR /app/servidor

COPY servidor/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY servidor/app.py servidor/carteira_notas.py ./
COPY web /app/web

RUN useradd --create-home --uid 10001 appuser \
	&& chown -R appuser:appuser /app

USER appuser

EXPOSE 5000

# O Render define PORT; localmente usa 5000. As threads evitam que o download
# do catálogo (que pode levar minutos) bloqueie o worker inteiro.
CMD ["sh", "-c", "exec gunicorn -b 0.0.0.0:${PORT:-5000} -w 2 --threads 4 --timeout 120 app:app"]
