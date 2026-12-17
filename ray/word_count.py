import base64
import json
import os

import ray


@ray.remote
def count_words(words):
    return {
        "words": len(words),
        "node": ray.get_runtime_context().get_node_id(),
    }


if __name__ == "__main__":
    text = base64.b64decode(os.environ["MUSE_CONTROL_INPUT"]).decode("utf-8")
    words = text.split()
    ray.init(address="auto")
    try:
        tasks = [count_words.remote(words[i::4]) for i in range(min(4, len(words)))]
        results = ray.get(tasks, timeout=90)
        summary = {
            "words": sum(result["words"] for result in results),
            "tasks": len(tasks),
            "nodes": len({result["node"] for result in results}),
        }
        print("MUSE_CONTROL_RESULT " + json.dumps(summary), flush=True)
    finally:
        ray.shutdown()
