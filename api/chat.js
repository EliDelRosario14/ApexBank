export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // 1. Check for Groq or Gemini API keys
  const groqKey = process.env.GROQ_API_KEY ? process.env.GROQ_API_KEY.trim() : null;
  const geminiKey = process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY.trim() : null;

  if (!groqKey && !geminiKey) {
    return res.status(200).json({ reply: "Configuration Error: No API key found. Please set GROQ_API_KEY or GEMINI_API_KEY in Vercel settings." });
  }

  try {
    const { message, history, action } = req.body;

    // 2. Define System Prompts
    let systemPrompt = "";
    if (action === "generate_scenario") {
      systemPrompt = "You are a customer service scenario generator for a bank. Generate a random frustrated customer issue and opening line in 2 short sentences. Do NOT output JSON.";
    } else if (action === "grade" || (message && message.includes("PETR scorecard"))) {
      systemPrompt = "You are a BPO Quality Assurance Auditor. Evaluate the associate on Plan, Engage, Transition, Recommend. Return ONLY a single raw JSON object: {\"Plan\": \"8/10\", \"Engage\": \"7/10\", \"Transition\": \"9/10\", \"Recommend\": \"8/10\", \"Feedback\": \"Good greeting and empathy.\"}";
    } else {
      systemPrompt = "CRITICAL ROLEPLAY RULE: You are strictly the BANK CUSTOMER on the phone. The user is the bank associate. Keep replies short (1-2 sentences). NEVER give associate/support instructions or pretend to be the bank.";
    }

    // -------------------------------------------------------------
    // OPTION A: GROQ PROVIDER (IF GROQ_API_KEY IS AVAILABLE)
    // -------------------------------------------------------------
    if (groqKey) {
      const modelsRes = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { "Authorization": `Bearer ${groqKey}` }
      });

      const modelsData = await modelsRes.json();

      if (!modelsRes.ok || !modelsData.data) {
        return res.status(200).json({ reply: `Groq Key Error: ${modelsData.error?.message || "Invalid GROQ_API_KEY."}` });
      }

      // STRICT FILTER: Exclude guardrails, whisper, vision, and third-party experimental models
      const validChatModels = modelsData.data
        .map(m => m.id)
        .filter(id => {
          const lower = id.toLowerCase();
          return !lower.includes("guard") && 
                 !lower.includes("whisper") && 
                 !lower.includes("vision") && 
                 !lower.includes("embed") && 
                 !lower.includes("orpheus") && 
                 !lower.includes("canopylabs") &&
                 !lower.includes("safetensors");
        });

      // Priority model order
      const preferred = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "gemma2-9b-it"];
      const selectedModel = preferred.find(p => validChatModels.includes(p)) || validChatModels[0];

      if (!selectedModel) {
        return res.status(200).json({ reply: "Error: No valid text chat models found for your Groq account." });
      }

      const cleanHistory = Array.isArray(history)
        ? history
            .filter(item => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
            .map(item => ({ role: item.role, content: item.content }))
        : [];

      const chatRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${groqKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: selectedModel,
          messages: [
            { role: "system", content: systemPrompt },
            ...cleanHistory,
            { role: "user", content: message || "Hello" }
          ],
          temperature: action === "grade" ? 0.1 : 0.7
        })
      });

      const chatData = await chatRes.json();
      if (chatRes.ok && chatData.choices?.[0]?.message?.content) {
        return res.status(200).json({ reply: chatData.choices[0].message.content });
      }

      return res.status(200).json({ reply: `Groq Error (${selectedModel}): ${chatData.error?.message || "Failed to respond."}` });
    }

    // -------------------------------------------------------------
    // OPTION B: GEMINI PROVIDER (FALLBACK IF GEMINI_API_KEY IS SET)
    // -------------------------------------------------------------
    if (geminiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${geminiKey}`;
      
      const contents = [
        { role: "user", parts: [{ text: `System Instructions: ${systemPrompt}` }] },
        ...(Array.isArray(history) ? history.map(h => ({
          role: h.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: h.content }]
        })) : []),
        { role: "user", parts: [{ text: message || "Hello" }] }
      ];

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents })
      });

      const data = await response.json();
      const replyText = data.candidates?.[0]?.content?.parts?.[0]?.text;

      if (replyText) return res.status(200).json({ reply: replyText });
      return res.status(200).json({ reply: "Gemini Error: " + (data.error?.message || JSON.stringify(data)) });
    }

  } catch (err) {
    return res.status(200).json({ reply: "Server Exception: " + err.message });
  }
}
