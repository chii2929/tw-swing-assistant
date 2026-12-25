FROM python:3.12-slim
WORKDIR /srv
ENV DATA_DIR=/data PYTHONUNBUFFERED=1
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
VOLUME /data
CMD ["python", "-m", "nexus", "serve"]
