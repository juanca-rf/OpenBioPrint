"""BioPrintOS Entry Point."""
import uvicorn
from bioprintos.api import app

if __name__ == "__main__":
    uvicorn.run("bioprintos.main:app", host="127.0.0.1", port=8000, reload=True)
