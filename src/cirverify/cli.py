# src/main\Circom/cli.py
import argparse
import json
from pathlib import Path
import sys
import os

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.append(os.path.abspath(os.getcwd()))
sys.path.append(os.path.abspath(os.path.join(
    os.path.dirname(__file__), "../../", "src")))


def main():
    BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sys.path.append(BASE_DIR)
    sys.path.append(os.path.abspath(os.getcwd()))

    for sub in ["parser", "astgen", "typecheck", "utils", "cdggen", "detect", "target"]:
        path = os.path.join(BASE_DIR, "cirverify", sub)
        if path not in sys.path:
            sys.path.append(path)

    from .core import detect, print_reports, report_to_file

    parser = argparse.ArgumentParser(
        description="CirVerify: Static analysis tool to detect ZKP vulnerabilities in Circom circuits.")
    parser.add_argument("input", help="Path to Circom file to analyze")
    parser.add_argument(
        "--json", help="Output JSON report to file", default=None)
    parser.add_argument("--check-inputs", action="store_true",
                        help="Check direct main constraints for conflicts")
    parser.add_argument("--input-spec", type=Path,
                        help="Check conflicts and inclusive source input ranges from a JSON file")
    args = parser.parse_args()
    ranges = {}
    if args.input_spec:
        from .input_spec import parse_source_spec
        try:
            ranges = parse_source_spec(json.loads(args.input_spec.read_text(encoding="utf-8-sig")))
        except (ValueError, OSError) as exc:
            parser.error(f"Cannot load input specification: {exc}")

    graphs, reports = detect(args.input)
    if not graphs or not reports:
        print("[Error] Analysis failed.")
        return

    print_reports(graphs, reports, primary_only=bool(args.check_inputs or args.input_spec))
    input_checks = None
    if args.check_inputs or args.input_spec:
        from .input_consistency import check_source_inputs
        source = Path(args.input).read_text(encoding="utf-8-sig")
        input_checks = check_source_inputs(source, ranges, filename=args.input)
        for check in input_checks:
            print(f"[{check['status']}] {check['name']}: {check['message']}")

    if args.json:
        if not args.json.endswith(".json"):
            print(f"[Error] Output file must end with '.json': {args.json}")
            return
        try:
            report_to_file(graphs, reports, args.json, input_checks=input_checks)
            print(f"[Success] Saved report to {args.json}")
        except Exception as e:
            print(f"[Error] Failed to write JSON report: {e}")
