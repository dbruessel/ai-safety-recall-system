import os
import sys
import zipfile
import requests
import tempfile
from pathlib import Path
import pandas as pd
from dotenv import load_dotenv
from supabase import create_client

# 1. Load Supabase Environment Variables (prefer service_role key over legacy/generic service key)
load_dotenv(override=False)
SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_SERVICE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_SERVICE_KEY")
)

if not SUPABASE_URL or not SUPABASE_SERVICE_KEY:
    raise ValueError(
        "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY) in environment variables."
    )

sb = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)

# Active HTTPS endpoint for post-2010 NHTSA recalls
NHTSA_FLAT_FILE_URL = "https://static.nhtsa.gov/odi/ffdd/rcl/FLAT_RCL_POST_2010.zip"


def calculate_severity(summary_text: str) -> int:
    """Calculates severity score based on key risk terms."""
    summary = str(summary_text).lower()
    if any(word in summary for word in ["fire", "crash", "loss of control", "brake"]):
        return 85
    elif any(word in summary for word in ["label", "sticker", "lighting"]):
        return 20
    return 40


def run_daily_ingestion():
    print("Starting optimized daily recall ingestion...")

    # Create temporary directory to store files on disk (prevents OOM errors)
    with tempfile.TemporaryDirectory() as temp_dir:
        zip_path = os.path.join(temp_dir, "recalls.zip")

        # 2. Stream download to disk in chunks
        print("Downloading NHTSA zip file to disk...")
        with requests.get(NHTSA_FLAT_FILE_URL, stream=True, timeout=120) as r:
            r.raise_for_status()
            with open(zip_path, "wb") as f:
                for chunk in r.iter_content(chunk_size=8192):
                    f.write(chunk)

        # 3. Extract to disk
        print("Extracting zip file...")
        with zipfile.ZipFile(zip_path, "r") as z:
            z.extractall(temp_dir)
            extracted_files = [f for f in z.namelist() if not f.startswith("__MACOSX")]
            txt_path = os.path.join(temp_dir, extracted_files[0])

        # 4. Read extracted file in chunks from disk
        print("Processing CSV in chunks...")
        chunks = pd.read_csv(
            txt_path,
            sep="\t",
            encoding="latin-1",
            header=None,
            low_memory=False,
            on_bad_lines="skip",
            quoting=3,
            chunksize=1000,
            usecols=[1, 2, 3, 4, 6, 20],  # Only load columns we need
        )

        total_processed = 0

        for chunk_idx, chunk in enumerate(chunks):
            definitions = []

            for _, row in chunk.iterrows():
                try:
                    # Index mapping matching usecols=[1, 2, 3, 4, 6, 20]:
                    campaign_number = str(row[1]).strip() if pd.notnull(row[1]) else None
                    if not campaign_number:
                        continue

                    summary_text = str(row[20]) if pd.notnull(row[20]) else ""

                    definition = {
                        "campaign_number": campaign_number,
                        "make": str(row[2]) if pd.notnull(row[2]) else "",
                        "model": str(row[3]) if pd.notnull(row[3]) else "",
                        "year": int(row[4]) if pd.notnull(row[4]) and str(row[4]).isdigit() else 0,
                        "component": str(row[6]) if pd.notnull(row[6]) else "",
                        "summary": summary_text,
                        "severity_score": calculate_severity(summary_text),
                    }
                    definitions.append(definition)
                except Exception:
                    continue

            # Batch upsert to Supabase
            if definitions:
                # DEDUPLICATION FIX: Deduplicate within the batch to prevent Postgres ON CONFLICT 21000 error
                unique_definitions = list({d["campaign_number"]: d for d in definitions}.values())

                try:
                    sb.table("recall_definitions").upsert(
                        unique_definitions,
                        on_conflict="campaign_number",
                    ).execute()
                    total_processed += len(unique_definitions)
                except Exception as e:
                    print(f"Error on chunk {chunk_idx}: {e}")

            if chunk_idx % 10 == 0:
                print(f"Processed chunk {chunk_idx} (~{total_processed} records synced so far)...")

    print(f"SUCCESS! Daily ingestion complete. Total records processed: {total_processed}")

    # 5. Run unified 4-campaign outbound sync (Campaigns A, B, C, D) after NHTSA sync completes
    print("\nStarting 4-campaign daily outbound lead sync...")
    try:
        # Resolve scripts directory across repo layouts (e.g. backend/app/services/ -> scripts/)
        candidate_dirs = [
            Path(__file__).resolve().parents[2] / "scripts",
            Path(__file__).resolve().parents[1] / "scripts",
            Path(__file__).resolve().parent / "scripts",
        ]
        for candidate in candidate_dirs:
            if candidate.exists() and str(candidate) not in sys.path:
                sys.path.insert(0, str(candidate))
        import importlib

        run_all_campaigns_mod = importlib.import_module("run_all_campaigns_cron")
        run_all_campaigns = run_all_campaigns_mod.run_all_campaigns

        run_all_campaigns(cap_a=15, cap_b=15, cap_c=15, cap_d=20)
    except Exception as e:
        print(f"Warning: Outbound 4-campaign sync encountered an error: {e}")


if __name__ == "__main__":
    run_daily_ingestion()