import json
import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "research" / "flow-index"))
from analyze import analyze, decompose


class IndexStudyTest(unittest.TestCase):
    def test_decomposition(self):
        result = decompose([(0,"a",1),(0,"b",9),(1,"a",2),(1,"a",2),(1,"b",10)])
        self.assertAlmostEqual(result["within"],1)
        self.assertAlmostEqual(result["after"]-result["before"],
                               result["within"]+result["composition"])

    def test_snapshot(self):
        data = json.loads((Path(__file__).resolve().parents[1] / "research" / "flow-index" / "observations.json").read_text(encoding="utf-8-sig"))
        result = analyze(data)
        self.assertEqual(result["merge_hours"]["n"],[22,77])
        self.assertAlmostEqual(result["merge_hours"]["standardized"],17.4401,places=3)
        for value in result.values():
            self.assertAlmostEqual(value["after"]-value["before"],
                                   value["within"]+value["composition"])


if __name__ == "__main__":
    unittest.main()
