"""Build the v3 caption request and its optional syntax-only decoding constraint."""
from pathlib import Path
import json
from caption_regions import schema,parse,validate
SYSTEM=(Path(__file__).with_name('planner_system.txt')).read_text()
def build_messages(brief,context):
 return [dict(role='system',content=SYSTEM),dict(role='user',content=json.dumps(dict(brief=brief,project=context,output_json_schema=schema(context)),separators=(',',':')))]
def decoding_constraint(tokenizer,context):
 from lmformatenforcer import JsonSchemaParser
 from lmformatenforcer.integrations.transformers import build_transformers_prefix_allowed_tokens_fn
 return build_transformers_prefix_allowed_tokens_fn(tokenizer,JsonSchemaParser(schema(context)))
def validate_response(raw,context):
 plan=parse(raw);validate(plan,context);return plan
