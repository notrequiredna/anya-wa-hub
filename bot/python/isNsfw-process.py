import sys
import json
import os
import logging
import warnings
import gc
from typing import Any, Dict, Union, Tuple

warnings.filterwarnings("ignore")
logging.getLogger("transformers").setLevel(logging.ERROR)

LIB_CACHE: Union[Tuple[Any, Any, Any, Any, Any, Any], None] = None

def send_json(type_str: str, content: Any) -> None:
    """
    Sends a structured JSON message to the standard output for the parent Node.js process.

    Args:
        type_str (str): The category of the message ('success', 'error', 'status').
        content (Any): The payload data, error message, or status update string.
    """
    msg = {"type": type_str}
    if type_str == "success": msg["data"] = content
    elif type_str == "error": msg["message"] = str(content)
    elif type_str == "status": msg["message"] = str(content)
    print(json.dumps(msg))
    sys.stdout.flush()

def load_libs() -> Tuple[Any, Any, Any, Any, Any, Any]:
    """
    Lazily loads heavy machine learning libraries (OpenCV, PIL, Transformers).
    Uses a global cache to ensure libraries are imported only once per process.

    Returns:
        Tuple[Any, Any, Any, Any, Any, Any]: A tuple containing (cv2, Image, ImageSequence, pipeline, AutoModelForImageClassification, AutoImageProcessor).
    
    Raises:
        SystemExit: If a dependency is missing.
    """
    global LIB_CACHE
    if LIB_CACHE is None:
        try:
            import cv2
            from PIL import Image, ImageSequence
            from transformers import pipeline, AutoModelForImageClassification, AutoImageProcessor
            LIB_CACHE = (cv2, Image, ImageSequence, pipeline, AutoModelForImageClassification, AutoImageProcessor)
        except ImportError as e:
            send_json("error", f"Missing dependency: {str(e)}")
            sys.exit(1)
    return LIB_CACHE

def run_init(payload: Dict[str, Any]) -> None:
    """
    Initializes the Python environment by pre-loading necessary libraries.

    Args:
        payload (Dict[str, Any]): The initialization payload (unused but required for signature compatibility).
    """
    load_libs()
    send_json("success", "Python Ready")

def run_analyze(payload: Dict[str, Any]) -> None:
    """
    Main entry point for analyzing media files. 
    Routes execution to specific handlers based on MIME type (Video, GIF, or Static Image).
    Supports offline-first model loading to prevent HuggingFace connection errors.

    Args:
        payload (Dict[str, Any]): Configuration object containing:
            - filePath (str): Path to the media file.
            - mimeType (str): MIME type of the file.
            - modelDir (str): Directory for model caching.
            - threshold (float): Sensitivity threshold (default 0.75).
            - model (str): Name of model to use ("prithivMLmods", "AdamCodd", or "Falconsai").
    """
    cv2, Image, ImageSequence, pipeline, AutoModel, AutoProcessor = load_libs()

    file_path = payload.get("filePath")
    mime_type = payload.get("mimeType", "image/jpeg")
    model_dir = payload.get("modelDir")
    
    should_watch_full = payload.get("shouldWatchFull", False)
    vid_frames_limit = payload.get("vidFramesLimit", 30)
    
    threshold = payload.get("threshold", 0.75)
    model_choice = payload.get("model", "prithivMLmods") 

    use_gpu = bool(payload.get("useGpu", False))
    if use_gpu:
        try:
            import torch
            use_gpu = torch.cuda.is_available()
        except Exception:
            use_gpu = False
    device = 0 if use_gpu else -1

    if not file_path or not isinstance(file_path, str):
        return send_json("error", "Invalid path")
    if not os.path.exists(file_path):
        return send_json("error", "File not found")

    classifier = None
    try:
        hf_model = "prithivMLmods/Mature-Content-Detection"
        
        if model_choice == "AdamCodd":
            hf_model = "AdamCodd/vit-base-nsfw-detector"
        elif model_choice == "Falconsai":
            hf_model = "Falconsai/nsfw_image_detection"

        model_obj = None
        processor_obj = None
        
        try:
            model_obj = AutoModel.from_pretrained(hf_model, cache_dir=model_dir, local_files_only=True)
            processor_obj = AutoProcessor.from_pretrained(hf_model, cache_dir=model_dir, local_files_only=True)
        except Exception:
            send_json("status", f"Downloading {hf_model}...")
            model_obj = AutoModel.from_pretrained(hf_model, cache_dir=model_dir, local_files_only=False)
            processor_obj = AutoProcessor.from_pretrained(hf_model, cache_dir=model_dir, local_files_only=False)

        classifier = pipeline(
            "image-classification", 
            model=model_obj, 
            image_processor=processor_obj,
            device=device
        )
        
        if mime_type.startswith("video"):
            result = scan_video(cv2, Image, classifier, file_path, vid_frames_limit, should_watch_full, threshold, hf_model)
        elif mime_type == "image/gif" or mime_type == "image/webp":
             img = Image.open(file_path)
             if getattr(img, "is_animated", False):
                 result = scan_animated_image(Image, ImageSequence, classifier, img, vid_frames_limit, should_watch_full, threshold, hf_model)
             else:
                 result = scan_image(Image, classifier, img, threshold, hf_model)
        else:
            result = scan_image(Image, classifier, file_path, threshold, hf_model)

        send_json("success", result)

    except Exception as e:
        send_json("error", str(e))
        
    finally:
        if classifier: del classifier 
        gc.collect() 

def scan_image(Image: Any, classifier: Any, img_path_or_obj: Union[str, Any], threshold: float, model_name: str) -> Dict[str, Any]:
    """
    Runs the classification model on a single static image.

    Args:
        Image (Any): The PIL.Image module.
        classifier (Any): The loaded Transformers pipeline.
        img_path_or_obj (Union[str, Any]): File path string or an existing PIL Image object.
        threshold (float): Sensitivity threshold for NSFW tagging.
        model_name (str): The name/ID of the model being used to direct output logic.

    Returns:
        Dict[str, Any]: Formatted result containing NSFW status, tag, and confidence score.
    """
    if isinstance(img_path_or_obj, str):
        img = Image.open(img_path_or_obj)
    else:
        img = img_path_or_obj 

    raw_preds = classifier(img)
    return format_output(raw_preds, threshold, model_name)

def scan_animated_image(Image: Any, ImageSequence: Any, classifier: Any, img_obj: Any, limit: int, watch_full: bool, threshold: float, model_name: str) -> Dict[str, Any]:
    """
    Iterates through frames of an animated image (GIF/WebP) to detect NSFW content.

    Args:
        Image (Any): The PIL.Image module.
        ImageSequence (Any): The PIL.ImageSequence module.
        classifier (Any): The loaded Transformers pipeline.
        img_obj (Any): The open PIL Image object.
        limit (int): Maximum number of frames to scan.
        watch_full (bool): If False, stops scanning immediately upon finding an NSFW frame.
        threshold (float): Sensitivity threshold for early exit.
        model_name (str): The name/ID of the model being used.

    Returns:
        Dict[str, Any]: The result of the worst-scoring frame (highest NSFW probability) or the last scanned frame.
    """
    worst_score = -1
    worst_data = None
    
    frame_count = 0
    for frame in ImageSequence.Iterator(img_obj):
        frame_count += 1
        if frame_count > limit: break
        
        rgb_frame = frame.convert("RGB")
        data = scan_image(Image, classifier, rgb_frame, threshold, model_name)
        
        if data['isNsfw']:
            current_score = data['confidence']
            if current_score > worst_score:
                worst_score = current_score
                worst_data = data
            
            if not watch_full: break
            
    return worst_data if worst_data else scan_image(Image, classifier, img_obj, threshold, model_name)

def scan_video(cv2: Any, Image: Any, classifier: Any, video_path: str, limit: int, watch_full: bool, threshold: float, model_name: str) -> Dict[str, Any]:
    """
    Scans a video file frame-by-frame (one frame per second) for NSFW content.

    Args:
        cv2 (Any): The OpenCV module.
        Image (Any): The PIL.Image module.
        classifier (Any): The loaded Transformers pipeline.
        video_path (str): Path to the video file.
        limit (int): Maximum seconds/frames to scan.
        watch_full (bool): If False, stops scanning immediately upon finding an NSFW frame.
        threshold (float): Sensitivity threshold for early exit.
        model_name (str): The name/ID of the model being used.

    Returns:
        Dict[str, Any]: The result of the worst-scoring frame found.
    """
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened(): raise Exception("Cannot open video")

    fps = cap.get(cv2.CAP_PROP_FPS)
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    duration = total_frames / fps if fps > 0 else 0
    
    seconds_to_scan = min(int(duration) + 1, limit) 
    
    worst_score = -1
    worst_data = None

    for i in range(seconds_to_scan):
        send_json("status", f"Scanning frame {i+1}/{seconds_to_scan}...")
        
        cap.set(cv2.CAP_PROP_POS_MSEC, i * 1000)
        ret, frame = cap.read()
        if not ret: break

        rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(rgb_frame)
        
        data = scan_image(Image, classifier, pil_img, threshold, model_name)
        
        if data['isNsfw']:
            current_score = data['confidence']
            if current_score > worst_score:
                worst_score = current_score
                worst_data = data
            
            if not watch_full:
                send_json("status", "NSFW found! Stopping early.")
                break

    cap.release()
    if not worst_data:
        return { "isNsfw": False, "tag": "Safe", "confidence": 1.0, "model_output": [] }
    return worst_data

def format_output(predictions: Any, threshold: float, model_name: str) -> Dict[str, Any]:
    """
    Formats raw model predictions into a standardized response.
    Applies custom logic based on the model used (e.g., 5-class filtering for prithivMLmods).

    Args:
        predictions (Any): The raw output list from the Hugging Face pipeline.
        threshold (float): The threshold used to determine the boolean 'isNsfw'.
        model_name (str): The name/ID of the model being used.

    Returns:
        Dict[str, Any]: A dictionary containing 'isNsfw' boolean, 'tag', 'confidence', and raw output.
    """
    sorted_preds = sorted(predictions, key=lambda x: x['score'], reverse=True)
    top = sorted_preds[0]
    top_label = top['label']
    top_score = top['score']
    
    is_nsfw = False
    
    if "prithivMLmods" in model_name:
        porn_score = next((p['score'] for p in predictions if p['label'] == 'Pornography'), 0)
        hentai_score = next((p['score'] for p in predictions if p['label'] == 'Hentai'), 0)
        is_nsfw = (porn_score > threshold) or (hentai_score > threshold)
        
    else: 
        nsfw_score = next((p['score'] for p in predictions if p['label'].lower() in ['nsfw', 'porn', 'unsafe']), 0)
        is_nsfw = nsfw_score > threshold

    return {
        "isNsfw": is_nsfw, 
        "tag": top_label,
        "confidence": round(top_score, 4),
        "model_output": predictions
    }

if __name__ == "__main__":
    for line in sys.stdin:
        if not line.strip(): continue
        try:
            data = json.loads(line)
            mode = data.get("mode", "analyze")
            if mode == "init": run_init(data)
            else: run_analyze(data)
            sys.stdout.flush()
        except Exception as e:
            send_json("error", f"Loop Error: {str(e)}")
