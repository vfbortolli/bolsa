FROM python:3.11-slim

WORKDIR /app/servidor

COPY servidor/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY servidor/app.py servidor/carteira_notas.py ./
COPY servidor/templates ./templates
COPY index.html calculadora.html carteira.html historico.html calculadora.css carteira-dashboard.css calculos.js carteira-csv.js app.js carteira-dashboard.js historico.js apuracao.js /app/

RUN useradd --create-home --uid 10001 appuser \
	&& chown -R appuser:appuser /app

USER appuser

EXPOSE 5000

# O Render define PORT; localmente usa 5000.
CMD ["sh", "-c", "exec gunicorn -b 0.0.0.0:${PORT:-5000} -w 2 --timeout 120 app:app"]
